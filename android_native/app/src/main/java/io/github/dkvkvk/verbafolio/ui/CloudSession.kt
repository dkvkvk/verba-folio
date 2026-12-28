package io.github.dkvkvk.verbafolio.ui

import android.app.Application
import android.net.Uri
import androidx.work.WorkManager
import io.github.dkvkvk.verbafolio.data.*
import io.github.dkvkvk.verbafolio.domain.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.sync.withLock
import java.io.IOException
import java.security.GeneralSecurityException
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

internal data class CloudAction(val title: String, val kind: String, val key: String)
internal data class CloudView(
    val account: String = "", val waiting: Boolean = false, val unlocked: Boolean = false,
    val remember: Boolean = false, val automatic: Boolean = false, val background: Boolean = false,
    val report: String = "", val busy: Boolean = false, val items: List<CloudAction> = emptyList(),
    val code: String = "", val recovery: Boolean = false, val lockedFile: Boolean = false, val stays: Boolean = false,
)

internal sealed interface CloudPrompt {
    fun cancel()
    class Confirm(val summary: CloudSummary, val restore: Boolean) : CloudPrompt {
        val answer = CompletableDeferred<Boolean>()
        override fun cancel() { answer.complete(false) }
    }
    class Select(val options: List<RestoreItem>) : CloudPrompt {
        val answer = CompletableDeferred<RestoreItem?>()
        override fun cancel() { answer.complete(null) }
    }
    class Save : CloudPrompt {
        val answer = CompletableDeferred<Uri?>()
        override fun cancel() { answer.complete(null) }
    }
}

internal class CloudSession(
    private val app: Application,
    private val scope: CoroutineScope,
    private val store: LearningStore,
    private val lastSync: MutableStateFlow<Long>,
    private val available: () -> Boolean,
) {
    private val vault = DeviceVault(app)
    @Volatile private var device: CloudDevice? = null
    @Volatile private var foreground = false
    private var scheduled: Job? = null
    val view = MutableStateFlow(CloudView())
    val prompt = MutableStateFlow<CloudPrompt?>(null)
    private var items = emptyList<CloudAction>()
    private var code = ""
    private var recovery = false
    private var message = ""
    private fun clearSession() {
        scheduled?.cancel()
        device = null
        items = emptyList()
        code = ""
        recovery = false
    }

    private fun state(busy: Boolean = true) {
        val d = device
        val account = d?.api?.takeIf { it.grant != null }?.let {
            val service = if (it.base == VerbaApi.DEFAULT_SERVICE + "/v1") "已登录" else it.base.removeSuffix("/v1")
            service + " · 档案 " + it.archive.take(8)
        }.orEmpty()
        view.value = CloudView(account, d?.api?.awaiting == true, d?.unlocked == true, d?.remember == true,
            d?.automatic == true, d?.background == true, message, busy, items, code, recovery, d == null && vault.exists(),
            d?.stay == true)
    }

    private fun launch(automatic: Boolean = false, logout: Boolean = false, work: suspend () -> Unit) {
        val old = view.value
        if (old.busy || !view.compareAndSet(old, old.copy(busy = true, report = "正在核对，请稍候…"))) return
        scope.launch(Dispatchers.IO) {
            var retry = false
            try {
                CloudDevice.mutex.withLock {
                    val job = currentCoroutineContext().job
                    val previous = device
                    if (previous?.stay == true && previous.api.grant != null) {
                        val saved = CloudDevice.restore(vault)
                        if (saved == null || !previous.sameLogin(saved)) {
                            clearSession()
                            error("本机授权已失效或已切换，请重新登录。")
                        }
                        device = previous.refreshed(saved)
                    }
                    val current = device
                    if (automatic && (current == null || !current.canAutoSync || !foreground || vault.locked ||
                            !available() || current.retryAt > System.currentTimeMillis())) {
                        retry = current?.canAutoSync == true && !vault.locked
                        if (current?.needsPreview == true) message = "请在前台预览并确认合并。"
                        return@withLock
                    }
                    current?.api?.active = { job.isActive && device === current && !vault.locked &&
                        (!automatic || foreground && available()) }
                    if (current != null && !logout) current.api.rotated = { current.persist(vault) }
                    try {
                        work()
                    } catch (failure: CloudFailure) {
                        if (current?.api?.grant != null && device === current && failure.revoked) {
                            clearSession()
                            if (current.stay) vault.forget()
                            WorkManager.getInstance(app).cancelUniqueWork(current.workName)
                        } else if (failure.temporary && current?.api?.grant != null && device === current) {
                            current.defer(failure)
                            current.persist(vault)
                            current.schedule(app)
                            retry = current.canAutoSync
                        } else if (automatic && current != null) {
                            current.needsPreview = true
                            current.persist(vault)
                        }
                        throw failure
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (failure: Exception) {
                        if (automatic && current != null && current.api.active()) {
                            current.needsPreview = true
                            current.persist(vault)
                        }
                        throw failure
                    } finally {
                        current?.api?.active = { true }
                        current?.api?.rotated = {}
                    }
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                message = when (error) {
                    is GeneralSecurityException -> "设备密钥不可用，请先解锁本机或重新登录。"
                    is CloudFailure -> error.message.orEmpty()
                    is IOException -> "无法写入本机，请检查存储空间和文件权限。"
                    is IllegalArgumentException, is IllegalStateException -> error.message?.takeIf {
                        it.firstOrNull()?.code?.let { n -> n in 0x4e00..0x9fff } == true
                    }?.take(120) ?: "请核对服务地址、档案格式及登录信息。"
                    else -> "本机未完成同步，请检查后重试。"
                }
            } finally {
                prompt.value = null
                state(false)
                if (retry) requestAuto()
            }
        }
    }

    fun resume() {
        foreground = true
        if (device == null && vault.exists()) {
            launch {
                device = CloudDevice.restore(vault)
                message = if (device?.needsPreview == true) "请在前台预览并确认合并。" else "已恢复本机授权。"
                requestAuto()
            }
        } else requestAuto()
    }

    fun pause() { foreground = false; scheduled?.cancel() }

    fun backgroundChanged() {
        if (!foreground || device?.stay != true || vault.locked) return
        launch {
            if (device?.needsPreview == true) message = "请在前台预览并确认合并。"
        }
    }

    fun changed() {
        val d = device ?: return
        d.schedule(app)
        requestAuto()
    }

    private fun requestAuto() {
        val d = device ?: return
        if (!foreground || !d.canAutoSync || vault.locked) return
        scheduled?.cancel()
        scheduled = scope.launch {
            delay(maxOf(2500L, d.retryAt - System.currentTimeMillis()))
            if (!foreground || device !== d || !d.canAutoSync || vault.locked) return@launch
            if (view.value.busy || !available()) return@launch
            sync("", "", automatic = true)
        }
    }

    private fun saveLogin() {
        val d = checkNotNull(device)
        if (d.api.grant != null && d.stay) {
            try { d.persist(vault) } catch (_: Exception) {
                d.stay = false
                message = "无法使用设备密钥，本次临时登录。请用同步口令解锁。"
            }
        }
    }

    fun connect(url: String, name: String, mode: Int, username: String, password: String, invite: String, stay: Boolean) = launch {
        check(device == null && !vault.exists()) { "请先退出本机授权。" }
        val api = VerbaApi(url)
        val result = if (mode == 2) api.join(name, invite.trim())
            else api.signIn(name, username, password, invite.takeIf { mode == 1 })
        device = CloudDevice(api).apply { this.stay = stay }
        recovery = true
        code = result
        message = if (api.awaiting) "请在原设备「设备与申请」中批准，再点完成配对。" else "已登录。输入同步口令预览合并。"
        saveLogin()
    }

    fun dismissCode() {
        code = ""
        view.value = view.value.copy(code = "")
    }

    fun complete() = launch {
        checkNotNull(device).api.complete()
        message = "配对完成，请输入同步口令。"
        saveLogin()
    }

    fun leave() = launch(logout = true) {
        val d = device
        val name = d?.workName
        scheduled?.cancel()
        if (name != null && d.api.archive.isNotEmpty()) WorkManager.getInstance(app).cancelUniqueWork(name)
        vault.forget()
        try {
            d?.api?.logout()
            message = "已退出，本机学习记录已保留。"
        } catch (_: Exception) {
            message = "已在本机退出，请在其他设备确认撤销。"
        } finally {
            clearSession()
        }
    }

    fun settings(remember: Boolean, automatic: Boolean, background: Boolean) = launch {
        val d = checkNotNull(device)
        val previous = booleanArrayOf(d.remember, d.automatic, d.background)
        require((!automatic && !background) || d.unlocked)
        d.remember = d.stay && remember
        d.automatic = automatic
        d.background = d.remember && automatic && background
        try {
            if (d.stay) d.persist(vault) else vault.forget()
        } catch (failure: Exception) {
            d.remember = previous[0]; d.automatic = previous[1]; d.background = previous[2]
            throw failure
        }
        if (!d.background && previous[2]) WorkManager.getInstance(app).cancelUniqueWork(d.workName)
        if (d.background) d.schedule(app)
        message = if (d.stay) "此设备已使用系统密钥保护授权。" else "仅在当前应用进程使用，关闭后需重新登录。"
        requestAuto()
    }

    fun manage(action: String, key: String = "") = launch {
        val api = checkNotNull(device).api
        items = emptyList()
        fun time(seconds: String) = Instant.ofEpochSecond(seconds.toLong()).atZone(ZoneId.systemDefault())
            .format(DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm"))
        when (action) {
            "pair" -> {
                code = api.pair()
                recovery = false
                message = "对方输入后，请到「设备与申请」核对并批准。"
            }
            "devices" -> {
                val data = api.devices()
                items = data.rows("pending").map { CloudAction("批准配对 · " + it.str("name"), "approve", it.str("id")) } +
                    data.rows("devices").map {
                        val me = api.device == it.str("id")
                        CloudAction((if (me) "本机" else "撤销") + " · " + it.str("name") + " · " + time(it.str("seen")),
                            if (me) "self" else "revoke", it.str("id"))
                    }
                message = "请先核对设备名称，再批准配对或撤销设备。"
            }
            "approve" -> { api.approve(key); message = "已批准，请在新设备上完成配对。" }
            "revoke" -> { api.revoke(key); message = "已撤销该设备的授权。" }
            "history" -> {
                items = api.history().map { r ->
                    CloudAction("第 " + r.str("version") + " 版 · " + time(r.str("ts")) +
                        " · " + r.num("size").toLong() / 1024 + " KiB · " + r.str("device").take(8), "history", r.str("version"))
                }
                message = if (items.isEmpty()) "暂无历史版本。" else "点选版本找回单条记录，恢复前须导出当前加密档案。"
            }
        }
    }

    private suspend fun <T> ask(question: CloudPrompt, answer: CompletableDeferred<T>): T {
        prompt.value = question
        return try { answer.await() } finally { prompt.value = null }
    }

    fun sync(entered: String, repeated: String, version: Long? = null, automatic: Boolean = false) = launch(automatic) {
        check(available()) { "请先完成当前导入或同步。" }
        val d = checkNotNull(device)
        val secret = entered.ifBlank { d.secret }
        val result = synchronize(d.api, RoomArchive(store), secret, repeated, automatic, version,
            confirm = { summary -> CloudPrompt.Confirm(summary, version != null).let { ask(it, it.answer) } },
            choose = { options ->
                require(options.isNotEmpty()) { "这一版没有可单独找回的差异记录。" }
                CloudPrompt.Select(options).let { ask(it, it.answer) }
            },
            backup = { wire ->
                val uri = CloudPrompt.Save().let { ask(it, it.answer) }
                if (uri != null) {
                    val bytes = Crypto.bytes(wire, Crypto.BACKUP_LIMIT)
                    checkNotNull(app.contentResolver.openOutputStream(uri, "wt")).use { it.write(bytes) }
                }
                uri != null
            })
        if (result == null) {
            message = "已取消，未提交预览。"
        } else {
            d.secret = secret
            if (d.digest.isEmpty()) d.automatic = true
            d.record(app, result)
            d.persist(vault)
            lastSync.value = store.prefs.getLong("last-sync-at", 0)
            VerbaStatusWidgetProvider.refresh(app, store.snapshot())
            items = emptyList()
            message = when {
                !result.clean -> "本机还有新记录待同步。"
                result.sent -> "已保存新的加密版本。"
                else -> "同步完成，云端内容一致。"
            }
            if (!result.clean) changed()
        }
    }
}
