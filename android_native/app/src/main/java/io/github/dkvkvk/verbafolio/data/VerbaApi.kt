package io.github.dkvkvk.verbafolio.data

import io.github.dkvkvk.verbafolio.BuildConfig
import io.github.dkvkvk.verbafolio.domain.*
import kotlinx.serialization.json.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.TimeUnit

internal data class LoginDevice(val id: String, val name: String, val seen: Long, val current: Boolean) {
    val caption get() = name + if (current) " · 当前设备" else " · " + id.takeLast(6)
}

internal fun loginDevices(data: JsonObject, current: String): List<LoginDevice> {
    val ids = mutableSetOf<String>()
    val rows = data["devices"] as? JsonArray ?: error("无法读取设备列表。")
    return rows.map { item ->
        val row = item as? JsonObject ?: error("设备信息无效。")
        val id = row.str("id")
        val name = row.str("name")
        val seen = (row["seen"] as? JsonPrimitive)?.longOrNull ?: 0L
        require(id.matches(Regex("[a-f0-9]{32}")) && ids.add(id) && name.isNotBlank() &&
            name.codePointCount(0, name.length) <= 48 && name.none(Char::isISOControl) &&
            seen in 1L..253402214399L) { "设备信息无效。" }
        LoginDevice(id, name, seen, id == current)
    }.also { require(current in ids) { "设备列表已变更，请刷新。" } }
        .sortedWith(compareByDescending<LoginDevice> { it.current }.thenByDescending { it.seen })
}

internal class CloudFailure(val status: Int, val retry: Int = 0, detail: String = "") : Exception(
    when (detail) {
        "wrong_password" -> "当前密码不正确，账号未删除。"
        "account_required" -> "请用用户名和密码登录后再删除账号。"
        "invalid_login" -> "用户名或登录密码不正确。"
        "email_required" -> "请重新打开注册页，验证邮箱后再注册。"
        "email_format" -> "请填写有效的邮箱地址。"
        "invalid_invite" -> "邀请码无效或已过期。"
        "invalid_email_code" -> "邮箱验证码无效或已过期，请核对最新邮件。"
        "mail_unavailable" -> "暂时无法发送邮件，请稍后重试。"
        "mail_limit" -> "发送次数已达上限，请稍后重试。"
        "username_format" -> "用户名用 3–32 个汉字、字母、数字、短横线或下划线。"
        "password_length" -> "登录密码需要 6–128 个字符。"
        "registration_failed" -> "注册未完成，请核对用户名和邀请或恢复信息。"
        "invalid_credential" -> "邀请码或恢复码无效或已过期。"
        "approval_pending" -> "请先在原设备核对名称并批准，再点完成配对。"
        else -> when (status) {
            0 -> "连接中断，记录保留在本机，联网后可重试。"
            401 -> "授权失效，请重新登录。"
            404 -> "同步地址或历史版本不存在。"
            409 -> "设备状态已变化，请刷新或重新配对。"
            412 -> "云端有新记录，稍后重新合并。"
            413 -> "档案超过 9 MiB，请改用文件备份。"
            429 -> "操作较频繁，请在 $retry 秒后重试。"
            else -> "同步服务未完成请求，本机记录已保留。"
        }
    }
) {
    val temporary get() = status == 0 || status == 429 || status >= 500
    val unknownDevice = status == 404 && detail == "unknown_device"
    val revoked get() = status == 401 || status == 403
}

/** Only ciphertext crosses the archive endpoint. Cookies and redirects are never enabled. */
internal class VerbaApi(address: String, restored: JsonObject? = null) : CloudProvider {
    companion object {
        const val DEFAULT_SERVICE = "https://red2blue.xyz"
        private val strong = Regex("\"[a-f0-9]{32}\"")
        private val id = Regex("[a-f0-9]{32}")
        private val token = Regex("[A-Za-z0-9_-]{32,128}")
        private val json = "application/json; charset=utf-8".toMediaType()
        private val http = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
            .retryOnConnectionFailure(false).callTimeout(40, TimeUnit.SECONDS).build()
        fun endpoint(address: String): String {
            val parsed = address.trim().toHttpUrl()
            require(parsed.username.isEmpty() && parsed.password.isEmpty() && parsed.query == null && parsed.fragment == null &&
                parsed.encodedPath in setOf("/", "/v1", "/v1/") &&
                (parsed.isHttps || BuildConfig.DEBUG && parsed.host in setOf("127.0.0.1", "::1", "localhost"))
            ) { "请填写独立的 HTTPS 同步地址。" }
            return parsed.newBuilder().encodedPath("/v1").build().toString()
        }
    }
    val base = endpoint(address)
    var grant: JsonObject? = null
        private set
    val archive get() = grant?.str("archive").orEmpty()
    val mode get() = grant?.str("sync_mode").orEmpty()
    val managed get() = mode == "account"
    @Volatile var accountKey = ""
        private set
    val device get() = grant?.str("device").orEmpty()
    private var expiry = 0L
    private var retryAt = 0L
    private var ticket = ""
    val awaiting get() = ticket.isNotBlank()
    private var cached: RemoteArchive? = null
    var rotated: () -> Unit = {}
    var active: () -> Boolean = { true }
    private class Pending(val tag: String?, val signature: String, val secret: String, val wire: JsonObject,
                          val nonce: String = UUID.randomUUID().toString())
    private var pending: Pending? = null

    init { if (restored != null) accept(restored, true) }

    private fun accept(data: JsonObject, restoring: Boolean = false): String {
        val life = data.str("expires_in").toLongOrNull() ?: 0
        require(life in 1..86400 && listOf("archive", "device").all { id.matches(data.str(it)) } &&
            listOf("access", "refresh").all { token.matches(data.str(it)) } &&
            (grant == null || data.str("archive") == archive && data.str("device") == device)) { "授权响应无效。" }
        require(data.str("sync_mode") in setOf("", "account", "passphrase") &&
            (mode.isEmpty() || mode == data.str("sync_mode"))) { "档案同步方式已变化，请重新登录。" }
        grant = JsonObject(data.filterKeys { it in setOf("archive", "device", "access", "refresh", "expires_in", "username", "sync_mode") })
        expiry = if (restoring) 0 else System.currentTimeMillis() + life * 1000
        ticket = ""
        if (!restoring) rotated()
        return data.str("recovery")
    }

    // Older builds saved a valid grant without the archive mode. Refresh it
    // before deciding whether to offer the legacy passphrase form.
    val resolvingMode get() = grant != null && mode.isEmpty() && expiry == 0L
    val profileId get() = keyId("$base/$archive")

    fun refreshIfNeeded() {
        val previous = checkNotNull(grant) { "请先登录或配对。" }
        if (expiry <= System.currentTimeMillis() + 15000) {
            val refresh = buildJsonObject { put("refresh", previous.str("refresh")) }
            accept(post("/session/refresh", refresh, false))
        }
    }

    private fun request(path: String, method: String = "GET", body: JsonObject? = null,
                        auth: Boolean = true, headers: Map<String, String> = emptyMap(), file: Boolean = false): RemoteArchive {
        check(active()) { "同步任务已取消。" }
        val wait = retryAt - System.currentTimeMillis()
        if (wait > 0) throw CloudFailure(429, (wait / 1000 + 1).toInt())
        val builder = Request.Builder().url(base + path)
        if (auth) {
            refreshIfNeeded()
            builder.header("Authorization", "Bearer " + checkNotNull(grant).str("access"))
        }
        headers.forEach { (key, value) -> builder.header(key, value) }
        val bytes = body?.let { Crypto.bytes(it, if (file) Crypto.CLOUD_LIMIT else 8192) }
        val req = builder.method(method, bytes?.toRequestBody(json)).build()
        try {
            http.newCall(req).execute().use { response ->
                check(active()) { "同步任务已取消。" }
                val tag = response.header("ETag")
                if (file && path == "/archive" && method == "GET") {
                    if (response.code == 304) {
                        require(tag != null && tag == cached?.revision && tag == headers["If-None-Match"])
                        return checkNotNull(cached)
                    }
                    if (response.code == 204) {
                        require(cached == null && response.header("X-Archive-State") == "empty")
                        return RemoteArchive(null, null)
                    }
                }
                if (response.code != 200) {
                    if (auth && response.code == 401) expiry = 0L
                    val delay = if (response.code == 429) (response.header("Retry-After")?.toIntOrNull() ?: 60)
                        .coerceIn(1, 3600) else 0
                    retryAt = System.currentTimeMillis() + delay * 1000
                    val detail = runCatching { Crypto.parse(response.data(8192), 8192).str("error") }.getOrDefault("")
                    throw CloudFailure(response.code, delay, detail)
                }
                require(response.body?.contentType()?.let { it.type == "application" && it.subtype == "json" } == true &&
                    (!file || tag != null && strong.matches(tag))) { "服务返回格式不正确。" }
                val limit = if (file && method == "GET") Crypto.CLOUD_LIMIT else 65536
                return RemoteArchive(Crypto.parse(response.data(limit), limit), tag)
            }
        } catch (_: IOException) { throw CloudFailure(0) }
    }

    private fun post(path: String, data: JsonObject, auth: Boolean = true) =
        checkNotNull(request(path, "POST", data, auth).payload)

    private fun keyId(key: String) = MessageDigest.getInstance("SHA-256").digest(key.encodeToByteArray())
        .joinToString("") { "%02x".format(it.toInt() and 255) }

    fun accountSecret(): String {
        check(managed)
        if (accountKey.isBlank()) {
            val data = checkNotNull(request("/archive/key").payload)
            val key = data.str("key")
            require(data.str("archive") == archive && key.matches(Regex("[a-f0-9]{64}")) &&
                data.str("key_id") == keyId(key)) { "云端暂时无法打开档案，本机记录已保留。" }
            accountKey = key
        }
        return accountKey
    }

    fun emailRequired(): Boolean = try {
        val required = request("/accounts/registration", auth = false).payload?.get("email_required")
        when (required) {
            JsonPrimitive(true) -> true
            JsonPrimitive(false) -> false
            else -> error("暂时无法读取注册要求，请稍后重试。")
        }
    } catch (failure: CloudFailure) {
        if (failure.status == 404 || failure.status == 405) false else throw failure
    }

    fun emailCode(invite: String, email: String) {
        val result = post("/accounts/email-code", buildJsonObject {
            put("code", invite.trim())
            put("email", email.trim())
        }, false)
        check(result["ok"] == JsonPrimitive(true)) { "暂时无法发送邮件，请稍后重试。" }
    }

    fun signIn(name: String, user: String, password: String, code: String? = null,
               email: String = "", pin: String = ""): String {
        check(grant == null)
        val data = buildJsonObject {
            put("name", name.trim()); put("username", user.trim()); put("password", password)
            if (code != null) put("code", code.trim())
            if (code?.startsWith("invite-") == true && email.isNotBlank()) {
                put("email", email.trim())
                put("email_code", pin.trim())
            }
        }
        return accept(post(if (code == null) "/accounts/login" else "/accounts/register", data, false))
    }

    fun join(name: String, code: String): String {
        check(grant == null)
        val pair = code.matches(Regex("[0-9A-Fa-f]{12}"))
        val data = buildJsonObject { put("name", name.trim()); put("code", if (pair) code.uppercase() else code) }
        if (!pair) return accept(post("/pairings", data, false))
        ticket = post("/pairings/claim", data, false).str("ticket").also { require(token.matches(it)) }
        return ""
    }
    fun complete() = accept(post("/pairings/complete", buildJsonObject { put("ticket", ticket) }, false))
    fun pair() = post("/pairings", buildJsonObject {}).str("code")
    fun devices() = checkNotNull(request("/devices").payload)
    fun history() = checkNotNull(request("/versions").payload).rows("versions")
    fun approve(key: String) {
        require(id.matches(key))
        post("/pairings/approve", buildJsonObject { put("id", key) })
    }
    fun revoke(key: String) {
        require(id.matches(key) && key != device)
        check(request("/devices/$key", "DELETE").payload?.get("ok") == JsonPrimitive(true)) { "未确认设备退出，请刷新。" }
    }
    fun deleteAccount(password: String) {
        val result = post("/accounts/delete", buildJsonObject { put("password", password) })
        check(result["ok"] == JsonPrimitive(true)) { "未确认删除成功，请重新登录核对。" }
    }

    fun logout() {
        try { if (grant != null) request("/session", "DELETE") }
        finally { grant = null; cached = null; pending = null; ticket = ""; accountKey = "" }
    }

    override fun pull(): RemoteArchive {
        val headers = cached?.revision?.let { mapOf("If-None-Match" to it) }.orEmpty()
        return request("/archive", headers = headers, file = true)
    }
    fun read(secret: String, version: Long? = null): RemoteArchive {
        require(secret.isNotBlank() && (version == null || version > 0))
        val result = if (version == null) pull() else request("/versions/$version", file = true)
        val wire = result.payload ?: return result
        require(wire.str("format") == Crypto.FORMAT) { "仅接受加密档案。" }
        val clear = CloudArchive.validate(Crypto.decrypt(wire, secret, Crypto.CLOUD_LIMIT))
        if (version == null) cached = result
        return RemoteArchive(clear, result.revision)
    }

    fun prepare(doc: JsonObject, signature: String, secret: String, previous: RemoteArchive): JsonObject {
        require(secret.isNotBlank())
        val replay = pending
        if (replay != null && replay.tag == previous.revision && replay.signature == signature && replay.secret == secret) {
            return replay.wire
        }
        val wire = Crypto.encrypt(CloudArchive.validate(doc), secret, Crypto.CLOUD_LIMIT)
        pending = Pending(previous.revision, signature, secret, wire)
        return wire
    }
    fun acknowledged() { pending = null }
    override fun push(payload: JsonObject, previous: RemoteArchive): String {
        val tag = previous.revision
        require(payload.str("format") == Crypto.FORMAT && (tag == null && previous.payload == null || tag != null && strong.matches(tag)))
        val prepared = pending?.takeIf { it.tag == tag && it.wire == payload }
        val nonce = prepared?.nonce ?: UUID.randomUUID().toString()
        val headers = if (tag != null) mutableMapOf("If-Match" to tag) else mutableMapOf("If-None-Match" to "*")
        if (accountKey.isNotEmpty() && prepared?.secret == accountKey) headers["X-Verba-Key-Id"] = keyId(accountKey)
        val result = request("/archive", "PUT", payload, headers = headers + ("Idempotency-Key" to nonce), file = true)
        require((result.payload?.str("version")?.toLongOrNull() ?: 0) > 0)
        cached = RemoteArchive(payload, result.revision)
        acknowledged()
        return checkNotNull(result.revision)
    }
}
