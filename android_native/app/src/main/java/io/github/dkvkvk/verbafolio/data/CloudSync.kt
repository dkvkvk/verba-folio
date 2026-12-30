package io.github.dkvkvk.verbafolio.data

import io.github.dkvkvk.verbafolio.domain.*
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.serialization.json.JsonObject

internal interface CloudLocal {
    suspend fun read(): JsonObject
    fun wire(doc: JsonObject): JsonObject = doc
    suspend fun commit(before: JsonObject, next: JsonObject, active: () -> Boolean): Boolean
}

internal class RoomArchive(private val store: LearningStore) : CloudLocal {
    override suspend fun read() = store.snapshot()
    override fun wire(doc: JsonObject) = store.wire(doc)
    override suspend fun commit(before: JsonObject, next: JsonObject, active: () -> Boolean) =
        store.commitCloud(before, next, active)
}

internal data class CloudResult(val tag: String, val digest: String, val sent: Boolean, val clean: Boolean)

/** The same state machine is used by explicit preview, foreground resume and network-constrained work. */
internal suspend fun synchronize(
    api: VerbaApi, local: CloudLocal, secret: String, repeated: String = "", automatic: Boolean = false,
    version: Long? = null, confirm: suspend (CloudSummary) -> Boolean = { false },
    choose: suspend (List<RestoreItem>) -> RestoreItem? = { null },
    backup: suspend (JsonObject) -> Boolean = { false },
): CloudResult? {
    val managed = secret.isBlank() && api.managed
    val credential = if (managed) api.accountSecret() else secret
    require(credential.isNotBlank()) { "请输入同步口令。" }
    require(!automatic || version == null)
    suspend fun checkActive() {
        currentCoroutineContext().ensureActive()
        check(api.active()) { "同步目标已改变，请重新预览。" }
    }
    var past = version?.let { api.read(credential, it).payload }
    repeat(3) { attempt ->
        checkActive()
        val before = CloudArchive.validate(local.read())
        val remote = api.read(credential)
        checkActive()
        if (remote.payload == null) {
            require(past == null && (managed || (!automatic && secret == repeated))) { "首次创建请重复输入一致的同步口令。" }
        }
        var merged = remote.payload?.let { SyncMerge.merge(before, it) } ?: before
        past?.let {
            val option = choose(CloudArchive.options(it, merged)) ?: return null
            merged = CloudArchive.recover(merged, option)
        }
        val summary = CloudArchive.changes(before, remote.payload, merged)
        if (automatic && !managed && api.mode != "passphrase") {
            check(summary.local > 0 && summary.deleted == 0 && summary.remoteDeleted == 0) {
                "本机为空或存在删除变更，请手动预览。"
            }
        } else if (!automatic) {
            if (!confirm(summary)) return null
            checkActive()
            if (local.read() != before || api.read(credential).revision != remote.revision) return@repeat
        }
        val digest = CloudArchive.digest(merged)
        val wire = if (digest == CloudArchive.digest(remote.payload)) null else
            api.prepare(local.wire(merged), digest, credential, remote)
        if (past != null && !backup(Crypto.encrypt(local.wire(before), credential))) return null
        checkActive()
        if (!local.commit(before, merged, api.active)) return@repeat
        past = null // Any selected history item is now a local edit, even on a 412 or timeout.
        if (local.read() != merged) return@repeat
        checkActive()
        try {
            val tag = if (wire != null) api.push(wire, remote) else checkNotNull(remote.revision)
            checkActive()
            api.acknowledged()
            return CloudResult(tag, digest, wire != null, local.read() == merged)
        } catch (conflict: CloudFailure) {
            if (conflict.status != 412 || attempt == 2) throw conflict
        }
    }
    error("预览期间本机或云端有新记录，请稍后重新预览。")
}
