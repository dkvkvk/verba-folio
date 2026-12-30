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

internal data class CloudVersion(val title: String, val version: Long)
internal data class CloudView(
    val account: String = "", val unlocked: Boolean = false,
    val remember: Boolean = false, val automatic: Boolean = false, val background: Boolean = false,
    val report: String = "", val busy: Boolean = false, val items: List<CloudVersion> = emptyList(),
    val code: String = "", val lockedFile: Boolean = false, val stays: Boolean = false,
    val mode: String = "",
)

internal sealed interface CloudPrompt {
    fun cancel()
    class Confirm(val summary: CloudSummary, val restore: Boolean, val managed: Boolean) : CloudPrompt {
        val answer = CompletableDeferred<Boolean>()
        override fun cancel() { answer.complete(false) }
    }
    class Select(val options: List<RestoreItem>) : CloudPrompt {
        val answer = CompletableDeferred<RestoreItem?>()
        override fun cancel() { answer.complete(null) }
    }
    class Save(val managed: Boolean) : CloudPrompt {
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
    @androidx.annotation.VisibleForTesting
    internal var createApi = { VerbaApi(VerbaApi.DEFAULT_SERVICE) }
    private val vault = DeviceVault(app)
    @Volatile private var device: CloudDevice? = null
    @Volatile private var foreground = false
    private var scheduled: Job? = null
    val view = MutableStateFlow(CloudView())
    val registrationEmail = MutableStateFlow<Boolean?>(null)
    val resendAt = MutableStateFlow(0L)
    val prompt = MutableStateFlow<CloudPrompt?>(null)
    private var items = emptyList<CloudVersion>()
    private var code = ""
    private var message = ""
    private fun clearSession() {
        scheduled?.cancel()
        device = null
        items = emptyList()
        code = ""
    }

    private fun state(busy: Boolean = true) {
        val d = device
        val account = d?.api?.takeIf { it.grant != null }?.let {
            val service = if (it.base == VerbaApi.DEFAULT_SERVICE + "/v1") "已登录" else it.base.removeSuffix("/v1")
            listOf(it.grant?.str("username").orEmpty(), service).filter(String::isNotBlank).joinToString(" · ")
        }.orEmpty()
        view.value = CloudView(account, d?.unlocked == true, d?.remember == true,
            d?.automatic == true, d?.background == true, message, busy, items, code, d == null && vault.exists(),
            d?.stay == true, d?.api?.mode.orEmpty())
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
                message = "无法使用设备密钥，本次临时登录。"
            }
        }
    }

    fun registrationPolicy() {
        if (registrationEmail.value == null) launch {
            registrationEmail.value = createApi().emailRequired()
            message = ""
        }
    }

    fun sendEmail(invite: String, email: String) = launch {
        check(device == null && registrationEmail.value == true) { "请返回注册页后重试。" }
        createApi().emailCode(invite, email)
        resendAt.value = android.os.SystemClock.elapsedRealtime() + 60000
        message = "验证码已发送，5 分钟内有效。请留意垃圾邮件。"
    }

    fun connect(username: String, password: String, credential: String?, stay: Boolean,
                email: String = "", pin: String = "") = launch {
        check(device == null && !vault.exists()) { "请先退出本机授权。" }
        val api = createApi()
        val result = api.signIn("Android 手机", username, password, credential, email, pin)
        device = CloudDevice(api).apply { this.stay = stay }
        code = result
        message = when (api.mode) {
            "account" -> "首次同步前请确认本机记录属于你。"
            "passphrase" -> "旧档案需要输入原同步口令。"
            else -> "已登录。"
        }
        saveLogin()
    }

    fun dismissCode() {
        code = ""
        view.value = view.value.copy(code = "")
    }

    fun deleteAccount(password: String) = launch {
        val d = checkNotNull(device)
        d.api.deleteAccount(password)
        clearSession()
        WorkManager.getInstance(app).cancelUniqueWork(d.workName)
        vault.forget()
        message = "账号已删除，本机学习记录已保留。"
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
        d.background = d.stay && (d.api.managed || d.remember) && automatic && background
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

    fun backupSecret() = device?.api?.accountKey.orEmpty()

    fun history() = launch {
        val format = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm").withZone(ZoneId.systemDefault())
        items = checkNotNull(device).api.history().map { row ->
            val version = row.str("version").toLong()
            val time = format.format(Instant.ofEpochSecond(row.str("ts").toLong()))
            CloudVersion("第 $version 版 · $time · " + row.num("size").toLong() / 1024 + " KiB", version)
        }
        message = if (items.isEmpty()) "暂无历史版本。" else "点选版本找回单条记录，恢复前须导出当前加密档案。"
    }

    private suspend fun <T> ask(question: CloudPrompt, answer: CompletableDeferred<T>): T {
        prompt.value = question
        return try { answer.await() } finally { prompt.value = null }
    }

    fun sync(entered: String, repeated: String, version: Long? = null, automatic: Boolean = false) = launch(automatic) {
        check(available()) { "请先完成当前导入或同步。" }
        val d = checkNotNull(device)
        val secret = if (d.api.managed) "" else entered.ifBlank { d.secret }
        val result = synchronize(d.api, RoomArchive(store), secret, repeated, automatic, version,
            confirm = { summary ->
                if (d.api.managed && d.unlocked && version == null && summary.local > 0 &&
                    summary.deleted == 0 && summary.remoteDeleted == 0 && summary.conflicts == 0) true
                else CloudPrompt.Confirm(summary, version != null, d.api.managed).let { ask(it, it.answer) }
            },
            choose = { options ->
                require(options.isNotEmpty()) { "这一版没有可单独找回的差异记录。" }
                CloudPrompt.Select(options).let { ask(it, it.answer) }
            },
            backup = { wire ->
                val uri = CloudPrompt.Save(d.api.managed).let { ask(it, it.answer) }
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
