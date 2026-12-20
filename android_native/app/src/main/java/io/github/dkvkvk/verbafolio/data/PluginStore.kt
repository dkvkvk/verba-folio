package io.github.dkvkvk.verbafolio.data

import android.content.Context
import android.content.SharedPreferences
import androidx.core.content.edit
import io.github.dkvkvk.verbafolio.domain.items
import io.github.dkvkvk.verbafolio.domain.num
import io.github.dkvkvk.verbafolio.domain.obj
import io.github.dkvkvk.verbafolio.domain.str
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.net.URI
import java.security.MessageDigest
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import java.util.concurrent.TimeUnit

data class BuiltinModuleSpec(
    val id: String,
    val title: String,
    val desc: String,
)

data class PluginFileSpec(
    val path: String,
    val bytes: Long,
    val sha256: String,
)

data class PluginEntry(
    val id: String,
    val name: String,
    val version: String,
    val category: String,
    val author: String,
    val tabTitle: String,
    val tabDesc: String,
    val description: String,
    val view: String,
    val tags: List<String>,
    val guide: List<String>,
    val totalBytes: Long,
    val dataPath: String,
    val files: List<PluginFileSpec>,
)

data class PluginState(
    val entry: PluginEntry,
    val installed: Boolean,
    val enabled: Boolean,
    val installedVersion: String,
    val hasUpdate: Boolean,
)

data class GrammarToken(val kind: String, val text: String)

data class GrammarAnalysis(
    val tokens: List<GrammarToken>,
    val words: Int,
    val logic: Int,
    val clauses: Int,
    val inserts: Int,
    val advice: List<String>,
)

object PluginSpecs {
    const val REPOSITORY = "dkvkvk/verba-folio"
    const val MAX_FILE_BYTES = 5L * 1024 * 1024
    const val BUNDLE_FORMAT = "verba-folio-plugin-bundle-1"
    val VALID_VIEWS = setOf("lexicon", "guide", "grammar", "planner", "calculator")
    val OPTIONAL_MODULES = listOf(
        BuiltinModuleSpec("writing", "写译专项", "真题页的作文/翻译限时工坊入口"),
        BuiltinModuleSpec("personal_reading", "个人短文精读", "真题页的快速导入个人英文短文入口"),
        BuiltinModuleSpec("review", "复习与学情", "底部导航栏的错题复习、摘抄与学情分析"),
    )
    val CATEGORY_ORDER = listOf("词汇突破", "阅读精解", "写作翻译", "听力口语", "备考工具")
    val DEFAULT_REGISTRY_URLS = listOf(
        "https://raw.githubusercontent.com/$REPOSITORY/main/plugins/registry.json",
        "https://cdn.jsdelivr.net/gh/$REPOSITORY@main/plugins/registry.json",
    )
    val DEFAULT_FILE_BASES = listOf(
        "https://raw.githubusercontent.com/$REPOSITORY/main/plugins/",
        "https://cdn.jsdelivr.net/gh/$REPOSITORY@main/plugins/",
    )

    private val ID_RE = Regex("^[a-z0-9][a-z0-9-]{1,48}$")
    private val REL_RE = Regex("^[A-Za-z0-9._/-]+$")
    private val SHA_RE = Regex("^[a-f0-9]{64}$", RegexOption.IGNORE_CASE)
    private val LOGIC_RE = Regex(
        """\b(although|though|whereas|while|however|nevertheless|nonetheless|therefore|thus|hence|consequently|because|since|unless|until|provided|despite|instead|rather than|moreover|furthermore|yet|but)\b""",
        RegexOption.IGNORE_CASE,
    )
    private val CLAUSE_RE = Regex(
        """\b(which|that|who|whom|whose|where|when|whereby|wherein|whether|what|whatever|whoever)\b""",
        RegexOption.IGNORE_CASE,
    )
    private val MASTER_RE = Regex(
        """(\u2014[^\u2014]{4,90}\u2014|--[^-]{4,90}--|\([^()]{4,90}\)|\b(?:although|though|whereas|while|however|nevertheless|nonetheless|therefore|thus|hence|consequently|because|since|unless|until|provided|despite|instead|rather than|moreover|furthermore|yet|but|which|that|who|whom|whose|where|when|whereby|wherein|whether|what|whatever|whoever)\b)""",
        RegexOption.IGNORE_CASE,
    )

    fun safePluginId(id: String): Boolean = ID_RE.matches(id)

    fun safeRelPath(rel: String): Boolean {
        if (rel.isEmpty() || rel.length > 200) return false
        if (rel.startsWith("/") || rel.startsWith("\\") || rel.contains("..") || rel.contains("\\")) return false
        return REL_RE.matches(rel)
    }

    fun validateMirrorBase(raw: String): String {
        val clean = raw.trim()
        if (clean.isEmpty()) return ""
        val uri = try {
            URI(clean)
        } catch (_: Throwable) {
            throw IllegalArgumentException("镜像地址格式无效，请输入完整的 https:// 地址")
        }
        val scheme = (uri.scheme ?: "").lowercase(Locale.ROOT)
        val host = (uri.host ?: "").lowercase(Locale.ROOT)
        if (host.isEmpty()) throw IllegalArgumentException("镜像地址缺少主机名")
        if (!uri.userInfo.isNullOrEmpty()) throw IllegalArgumentException("镜像地址不允许包含账号凭证")
        val isLocal = host == "127.0.0.1" || host == "localhost"
        if (scheme != "https" && !(scheme == "http" && isLocal)) {
            throw IllegalArgumentException("插件镜像仅支持 HTTPS（本机测试允许 localhost / 127.0.0.1）")
        }
        val path = uri.rawPath ?: ""
        if (path.contains("..") || uri.rawQuery != null || uri.rawFragment != null) {
            throw IllegalArgumentException("镜像基地址不能包含 ..、查询参数或锚点")
        }
        return clean.trimEnd('/')
    }

    fun compareSemver(a: String, b: String): Int {
        val pa = a.split(".").map { it.toIntOrNull() ?: 0 }
        val pb = b.split(".").map { it.toIntOrNull() ?: 0 }
        for (i in 0 until 3) {
            val diff = pa.getOrElse(i) { 0 } - pb.getOrElse(i) { 0 }
            if (diff != 0) return diff
        }
        return 0
    }

    fun sha256Hex(bytes: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
        return digest.joinToString("") { String.format(Locale.ROOT, "%02x", it) }
    }

    fun formatBytes(size: Long): String {
        val n = size.coerceAtLeast(0L)
        return when {
            n < 1024L -> "$n B"
            n < 1024L * 1024L -> String.format(Locale.ROOT, "%.1f KiB", n / 1024.0)
            else -> String.format(Locale.ROOT, "%.2f MiB", n / (1024.0 * 1024.0))
        }
    }

    fun parseRegistry(raw: String): List<PluginEntry> {
        val root = Json.parseToJsonElement(raw).jsonObject
        val out = mutableListOf<PluginEntry>()
        for (elem in root.items("plugins")) {
            val obj = elem as? JsonObject ?: continue
            val id = obj.str("id")
            val name = obj.str("name")
            if (!safePluginId(id) || name.isBlank()) continue
            val fileSpecs = mutableListOf<PluginFileSpec>()
            var valid = true
            for (fElem in obj.items("files")) {
                if (fElem !is JsonObject) {
                    valid = false
                    break
                }
                val fObj = fElem
                val path = fObj.str("path")
                val bytes = fObj.num("bytes").toLong()
                val sha = fObj.str("sha256").lowercase(Locale.ROOT)
                if (!safeRelPath(path) || bytes <= 0L || bytes > MAX_FILE_BYTES || !SHA_RE.matches(sha)) {
                    valid = false
                    break
                }
                fileSpecs.add(PluginFileSpec(path, bytes, sha))
            }
            if (!valid || fileSpecs.isEmpty()) continue
            val total = obj.num("totalBytes").toLong().takeIf { it > 0L } ?: fileSpecs.sumOf { it.bytes }
            val dataPath = obj.obj("entry").str("data").ifBlank { "data.json" }
            if (!safeRelPath(dataPath)) continue
            out.add(
                PluginEntry(
                    id = id,
                    name = name,
                    version = obj.str("version").ifBlank { "1.0.0" },
                    category = obj.str("category").ifBlank { "备考工具" },
                    author = obj.str("author").ifBlank { "Verba Folio Official" },
                    tabTitle = obj.str("tabTitle").ifBlank { name },
                    tabDesc = obj.str("tabDesc").ifBlank { obj.str("description") },
                    description = obj.str("description"),
                    view = obj.str("view").ifBlank { "guide" },
                    tags = obj.items("tags").mapNotNull { (it as? JsonPrimitive)?.content },
                    guide = obj.items("guide").mapNotNull { (it as? JsonPrimitive)?.content },
                    totalBytes = total,
                    dataPath = dataPath,
                    files = fileSpecs,
                ),
            )
        }
        return out.sortedBy { it.id }
    }

    fun analyzeSentence(sentence: String): GrammarAnalysis {
        val clean = sentence.trim()
        if (clean.isEmpty()) return GrammarAnalysis(emptyList(), 0, 0, 0, 0, emptyList())
        val words = clean.split(Regex("\\s+")).count { it.isNotBlank() }
        val tokens = mutableListOf<GrammarToken>()
        var last = 0
        var logic = 0
        var clauses = 0
        var inserts = 0
        for (match in MASTER_RE.findAll(clean)) {
            val range = match.range
            if (range.first > last) tokens.add(GrammarToken("plain", clean.substring(last, range.first)))
            val text = match.value
            val kind = when {
                text.startsWith("\u2014") || text.startsWith("--") || text.startsWith("(") -> {
                    inserts++
                    "insert"
                }
                LOGIC_RE.matches(text) -> {
                    logic++
                    "logic"
                }
                CLAUSE_RE.matches(text) -> {
                    clauses++
                    "clause"
                }
                else -> "plain"
            }
            tokens.add(GrammarToken(kind, text))
            last = range.last + 1
        }
        if (last < clean.length) tokens.add(GrammarToken("plain", clean.substring(last)))
        val advice = buildList {
            if (inserts > 0) add("识别到 $inserts 处破折号/括号插入语：第一遍先跳过，直接连接前后主谓宾。")
            if (clauses > 0) add("识别到 $clauses 个从句引导词：按从句切分意群，先抓无引导词的主句谓语。")
            if (logic > 0) add("识别到 $logic 个逻辑信号词：重点留意转折或让步后的作者真实态度。")
            if (words >= 28) add("全句共 $words 词，属于典型考研/六级长难句，建议按标点与引导词拆段顺译。")
            if (isEmpty()) add("句式主干清晰，可直接按主谓宾顺序精读。")
        }
        return GrammarAnalysis(tokens, words, logic, clauses, inserts, advice)
    }
}

class PluginStore(
    private val rootDir: File,
    private val prefs: SharedPreferences,
    private val bundledRegistryProvider: () -> String?,
    private val registryUrls: List<String> = PluginSpecs.DEFAULT_REGISTRY_URLS,
    private val fileBases: List<String> = PluginSpecs.DEFAULT_FILE_BASES,
    private val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .followRedirects(true)
        .build(),
) {
    constructor(context: Context, prefs: SharedPreferences, assets: Assets) : this(
        rootDir = File(context.filesDir, "plugins"),
        prefs = prefs,
        bundledRegistryProvider = {
            try {
                assets.asset("plugins-registry.json")
            } catch (_: Throwable) {
                null
            }
        },
    )

    private val cacheFile = File(rootDir, "registry-cache.json")
    private var catalog: List<PluginEntry> = emptyList()
    private val installedMeta = mutableMapOf<String, Pair<String, Boolean>>()

    private val _plugins = MutableStateFlow<List<PluginState>>(emptyList())
    val plugins: StateFlow<List<PluginState>> = _plugins.asStateFlow()

    private val _busy = MutableStateFlow<Set<String>>(emptySet())
    val busy: StateFlow<Set<String>> = _busy.asStateFlow()

    private val _refreshing = MutableStateFlow(false)
    val refreshing: StateFlow<Boolean> = _refreshing.asStateFlow()

    private val _mirrorBase = MutableStateFlow("")
    val mirrorBase: StateFlow<String> = _mirrorBase.asStateFlow()

    private val _hiddenModules = MutableStateFlow<Set<String>>(emptySet())
    val hiddenModules: StateFlow<Set<String>> = _hiddenModules.asStateFlow()

    init {
        loadMirrorBase()
        loadHiddenModules()
        loadInstalledMeta()
        loadInitialCatalog()
        emitStates()
    }

    private fun loadMirrorBase() {
        val raw = prefs.getString(PREF_MIRROR, "").orEmpty()
        _mirrorBase.value = runCatching { PluginSpecs.validateMirrorBase(raw) }.getOrDefault("")
    }

    fun setMirrorBase(raw: String): Result<String> = runCatching {
        val clean = PluginSpecs.validateMirrorBase(raw)
        _mirrorBase.value = clean
        prefs.edit {
            if (clean.isEmpty()) remove(PREF_MIRROR) else putString(PREF_MIRROR, clean)
        }
        clean
    }

    private fun effectiveRegistryUrls(): List<String> {
        val m = _mirrorBase.value
        return if (m.isNotEmpty()) listOf("$m/registry.json") + registryUrls else registryUrls
    }

    private fun effectiveFileBases(): List<String> {
        val m = _mirrorBase.value
        return if (m.isNotEmpty()) listOf("$m/") + fileBases else fileBases
    }

    private fun loadHiddenModules() {
        val raw = prefs.getString(PREF_HIDDEN_MODULES, null) ?: return
        _hiddenModules.value = runCatching {
            Json.parseToJsonElement(raw).let { elem ->
                (elem as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.content }?.toSet().orEmpty()
            }
        }.getOrDefault(emptySet())
    }

    private fun saveHiddenModules() {
        val arr = buildJsonArray { _hiddenModules.value.sorted().forEach { add(JsonPrimitive(it)) } }
        prefs.edit { putString(PREF_HIDDEN_MODULES, arr.toString()) }
    }

    fun isModuleEnabled(id: String): Boolean = id !in _hiddenModules.value

    fun setModuleEnabled(id: String, enabled: Boolean) {
        _hiddenModules.value = if (enabled) _hiddenModules.value - id else _hiddenModules.value + id
        saveHiddenModules()
    }

    fun isMinimalMode(): Boolean = PluginSpecs.OPTIONAL_MODULES.all { it.id in _hiddenModules.value }

    fun setMinimalMode(minimal: Boolean) {
        _hiddenModules.value = if (minimal) PluginSpecs.OPTIONAL_MODULES.map { it.id }.toSet() else emptySet()
        saveHiddenModules()
    }

    private fun loadInstalledMeta() {
        installedMeta.clear()
        val raw = prefs.getString(PREF_INSTALLED, null) ?: return
        runCatching {
            val obj = Json.parseToJsonElement(raw).jsonObject
            for ((id, elem) in obj) {
                val rec = elem as? JsonObject ?: continue
                if (!PluginSpecs.safePluginId(id)) continue
                val version = rec.str("version").ifBlank { "1.0.0" }
                val enabled = (rec["enabled"] as? JsonPrimitive)?.booleanOrNull ?: true
                if (File(rootDir, "$id/plugin.json").isFile) {
                    installedMeta[id] = version to enabled
                }
            }
        }
    }

    private fun saveInstalledMeta() {
        val obj = buildJsonObject {
            for ((id, pair) in installedMeta) {
                put(id, buildJsonObject {
                    put("version", pair.first)
                    put("enabled", pair.second)
                })
            }
        }
        prefs.edit { putString(PREF_INSTALLED, obj.toString()) }
    }

    private fun loadInitialCatalog() {
        val bundled = bundledRegistryProvider()?.let { runCatching { PluginSpecs.parseRegistry(it) }.getOrNull() }.orEmpty()
        val cached = if (cacheFile.isFile) runCatching { PluginSpecs.parseRegistry(cacheFile.readText()) }.getOrNull().orEmpty() else emptyList()
        val merged = linkedMapOf<String, PluginEntry>()
        for (p in bundled) merged[p.id] = p
        for (p in cached) {
            val cur = merged[p.id]
            if (cur == null || PluginSpecs.compareSemver(p.version, cur.version) >= 0) {
                merged[p.id] = p
            }
        }
        catalog = merged.values.sortedBy { it.id }
    }

    private fun emitStates() {
        val seen = mutableSetOf<String>()
        val rows = catalog.map { entry ->
            seen.add(entry.id)
            val meta = installedMeta[entry.id]
            val hasFiles = meta != null && File(rootDir, "${entry.id}/plugin.json").isFile
            PluginState(
                entry = entry,
                installed = hasFiles,
                enabled = hasFiles && (meta?.second == true),
                installedVersion = if (hasFiles) meta?.first.orEmpty() else "",
                hasUpdate = hasFiles && PluginSpecs.compareSemver(entry.version, meta?.first ?: "0.0.0") > 0,
            )
        }.toMutableList()
        for ((id, meta) in installedMeta) {
            if (id in seen) continue
            val manifestFile = File(rootDir, "$id/plugin.json")
            if (!manifestFile.isFile) continue
            val obj = runCatching { Json.parseToJsonElement(manifestFile.readText()).jsonObject }.getOrNull() ?: continue
            val dataPath = obj.obj("entry").str("data").ifBlank { "data.json" }
            val entry = PluginEntry(
                id = id,
                name = obj.str("name").ifBlank { id },
                version = meta.first,
                category = obj.str("category").ifBlank { "备考工具" },
                author = obj.str("author").ifBlank { "本地导入" },
                tabTitle = obj.str("tabTitle").ifBlank { obj.str("name").ifBlank { id } },
                tabDesc = obj.str("tabDesc").ifBlank { obj.str("description") },
                description = obj.str("description"),
                view = obj.str("view").ifBlank { "guide" },
                tags = obj.items("tags").mapNotNull { (it as? JsonPrimitive)?.content },
                guide = obj.items("guide").mapNotNull { (it as? JsonPrimitive)?.content },
                totalBytes = obj.num("totalBytes").toLong().coerceAtLeast(0L),
                dataPath = if (PluginSpecs.safeRelPath(dataPath)) dataPath else "data.json",
                files = emptyList(),
            )
            rows.add(
                PluginState(
                    entry = entry,
                    installed = true,
                    enabled = meta.second,
                    installedVersion = meta.first,
                    hasUpdate = false,
                ),
            )
        }
        _plugins.value = rows
    }

    fun enabledPlugins(): List<PluginState> = _plugins.value.filter { it.installed && it.enabled }

    fun loadPluginData(pluginId: String): Pair<PluginEntry, JsonObject>? {
        val st = _plugins.value.find { it.entry.id == pluginId && it.installed && it.enabled } ?: return null
        if (!PluginSpecs.safeRelPath(st.entry.dataPath)) return null
        val dataFile = File(rootDir, "${st.entry.id}/${st.entry.dataPath}")
        if (!dataFile.isFile) return null
        val parsed = runCatching { Json.parseToJsonElement(dataFile.readText()).jsonObject }.getOrNull() ?: return null
        return st.entry to parsed
    }

    suspend fun refreshCatalog(): Result<Int> = withContext(Dispatchers.IO) {
        _refreshing.value = true
        try {
            var lastError: Throwable? = null
            for (url in effectiveRegistryUrls()) {
                runCatching {
                    val sep = if (url.contains("?")) "&" else "?"
                    val bytes = fetchBounded("$url${sep}t=${System.currentTimeMillis()}", PluginSpecs.MAX_FILE_BYTES)
                    val text = bytes.toString(Charsets.UTF_8)
                    val parsed = PluginSpecs.parseRegistry(text)
                    rootDir.mkdirs()
                    cacheFile.writeText(text, Charsets.UTF_8)
                    catalog = parsed
                    emitStates()
                    return@withContext Result.success(parsed.size)
                }.onFailure { lastError = it }
            }
            Result.failure(lastError ?: IllegalStateException("无法连接插件目录源"))
        } finally {
            _refreshing.value = false
        }
    }

    suspend fun install(pluginId: String): Result<PluginEntry> = withContext(Dispatchers.IO) {
        val entry = catalog.find { it.id == pluginId }
            ?: return@withContext Result.failure(IllegalArgumentException("目录中未找到插件：$pluginId"))
        _busy.value = _busy.value + pluginId
        val staging = File(rootDir, ".staging-$pluginId-${UUID.randomUUID()}")
        val target = File(rootDir, pluginId)
        try {
            staging.mkdirs()
            for (spec in entry.files) {
                val bytes = downloadVerified(pluginId, spec)
                val dest = File(staging, spec.path)
                dest.parentFile?.mkdirs()
                dest.writeBytes(bytes)
            }
            val manifestObj = Json.parseToJsonElement(File(staging, "plugin.json").readText()).jsonObject
            if (manifestObj.str("id") != pluginId) error("插件清单 ID 不一致")
            Json.parseToJsonElement(File(staging, entry.dataPath).readText()).jsonObject

            val backup = if (target.exists()) File(rootDir, ".backup-$pluginId-${UUID.randomUUID()}") else null
            if (backup != null && !target.renameTo(backup)) {
                target.deleteRecursively()
            }
            if (!staging.renameTo(target)) {
                if (backup != null && backup.exists()) backup.renameTo(target)
                error("无法写入本地插件目录")
            }
            backup?.deleteRecursively()

            val prevEnabled = installedMeta[pluginId]?.second ?: true
            installedMeta[pluginId] = entry.version to prevEnabled
            saveInstalledMeta()
            emitStates()
            Result.success(entry)
        } catch (err: Throwable) {
            Result.failure(err)
        } finally {
            staging.deleteRecursively()
            _busy.value = _busy.value - pluginId
        }
    }

    suspend fun upgradeAll(): Result<Int> {
        val targets = _plugins.value.filter { it.hasUpdate }
        var count = 0
        for (st in targets) {
            val res = install(st.entry.id)
            if (res.isFailure) return Result.failure(res.exceptionOrNull() ?: IllegalStateException("升级失败"))
            count++
        }
        return Result.success(count)
    }

    fun setEnabled(pluginId: String, enabled: Boolean) {
        val cur = installedMeta[pluginId] ?: return
        installedMeta[pluginId] = cur.first to enabled
        saveInstalledMeta()
        emitStates()
    }

    fun exportBundle(pluginId: String): Result<String> = runCatching {
        val st = _plugins.value.find { it.entry.id == pluginId && it.installed }
            ?: error("该插件尚未安装，无法导出离线包")
        val dataFile = File(rootDir, "$pluginId/${st.entry.dataPath}")
        if (!dataFile.isFile) error("插件数据文件不存在")
        val dataObj = Json.parseToJsonElement(dataFile.readText()).jsonObject
        val dataCanonical = dataObj.toString()
        val dataBytes = dataCanonical.toByteArray(Charsets.UTF_8)
        val digest = PluginSpecs.sha256Hex(dataBytes)
        val iso = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.ROOT).apply {
            timeZone = TimeZone.getTimeZone("UTC")
        }.format(Date())
        buildJsonObject {
            put("format", PluginSpecs.BUNDLE_FORMAT)
            put("exportedAt", iso)
            put("manifest", buildJsonObject {
                put("id", st.entry.id)
                put("name", st.entry.name)
                put("version", st.installedVersion.ifBlank { st.entry.version })
                put("category", st.entry.category)
                put("author", st.entry.author)
                put("tabTitle", st.entry.tabTitle)
                put("tabDesc", st.entry.tabDesc)
                put("description", st.entry.description)
                put("view", st.entry.view)
                put("tags", buildJsonArray { st.entry.tags.forEach { add(JsonPrimitive(it)) } })
                put("guide", buildJsonArray { st.entry.guide.forEach { add(JsonPrimitive(it)) } })
                put("totalBytes", dataBytes.size)
                put("entry", buildJsonObject { put("data", "data.json") })
            })
            put("data", dataObj)
            put("sha256", digest)
        }.toString()
    }

    suspend fun importBundle(rawJson: String): Result<PluginEntry> = withContext(Dispatchers.IO) {
        val rawBytes = rawJson.toByteArray(Charsets.UTF_8)
        if (rawBytes.size.toLong() > PluginSpecs.MAX_FILE_BYTES) {
            return@withContext Result.failure(IllegalArgumentException("离线插件包体积超出 5 MiB 安全限制"))
        }
        val parsed = runCatching { Json.parseToJsonElement(rawJson).jsonObject }.getOrNull()
            ?: return@withContext Result.failure(IllegalArgumentException("离线插件包 JSON 格式无效"))
        val manifestObj = parsed["manifest"] as? JsonObject
            ?: return@withContext Result.failure(IllegalArgumentException("离线包缺少 manifest 字段"))
        val dataObj = parsed["data"] as? JsonObject
            ?: return@withContext Result.failure(IllegalArgumentException("离线包缺少 data 字段"))
        val id = manifestObj.str("id")
        val name = manifestObj.str("name").trim()
        if (!PluginSpecs.safePluginId(id) || name.isEmpty()) {
            return@withContext Result.failure(IllegalArgumentException("插件清单 ID 或名称非法"))
        }
        val view = manifestObj.str("view").ifBlank { "guide" }
        if (view !in PluginSpecs.VALID_VIEWS) {
            return@withContext Result.failure(IllegalArgumentException("不支持的插件声明式视图类型：$view"))
        }
        val expectedSha = parsed.str("sha256").trim().lowercase(Locale.ROOT)
        val dataCanonical = dataObj.toString().toByteArray(Charsets.UTF_8)
        if (expectedSha.isNotEmpty()) {
            if (!Regex("^[a-f0-9]{64}$").matches(expectedSha)) {
                return@withContext Result.failure(IllegalArgumentException("离线包 SHA-256 摘要格式无效"))
            }
            val actualSha = PluginSpecs.sha256Hex(dataCanonical)
            if (actualSha != expectedSha) {
                return@withContext Result.failure(IllegalArgumentException("离线包 SHA-256 校验失败，文件可能已损坏或被篡改"))
            }
        }
        val version = manifestObj.str("version").ifBlank { "1.0.0" }
        val cleanManifest = buildJsonObject {
            put("id", id)
            put("name", name)
            put("version", version)
            put("category", manifestObj.str("category").ifBlank { "备考工具" })
            put("author", manifestObj.str("author").ifBlank { "本地导入" })
            put("tabTitle", manifestObj.str("tabTitle").ifBlank { name })
            put("tabDesc", manifestObj.str("tabDesc").ifBlank { manifestObj.str("description") })
            put("description", manifestObj.str("description"))
            put("view", view)
            put("tags", buildJsonArray { manifestObj.items("tags").mapNotNull { (it as? JsonPrimitive)?.content }.forEach { add(JsonPrimitive(it)) } })
            put("guide", buildJsonArray { manifestObj.items("guide").mapNotNull { (it as? JsonPrimitive)?.content }.forEach { add(JsonPrimitive(it)) } })
            put("totalBytes", dataCanonical.size)
            put("entry", buildJsonObject { put("data", "data.json") })
        }
        val staging = File(rootDir, ".staging-$id-${UUID.randomUUID()}")
        val target = File(rootDir, id)
        try {
            staging.mkdirs()
            File(staging, "plugin.json").writeText(cleanManifest.toString(), Charsets.UTF_8)
            File(staging, "data.json").writeBytes(dataCanonical)
            val backup = if (target.exists()) File(rootDir, ".backup-$id-${UUID.randomUUID()}") else null
            if (backup != null && !target.renameTo(backup)) target.deleteRecursively()
            if (!staging.renameTo(target)) {
                if (backup != null && backup.exists()) backup.renameTo(target)
                error("无法写入本地插件目录")
            }
            backup?.deleteRecursively()
            val prevEnabled = installedMeta[id]?.second ?: true
            installedMeta[id] = version to prevEnabled
            saveInstalledMeta()
            emitStates()
            val installedEntry = _plugins.value.find { it.entry.id == id }?.entry
                ?: error("导入后未能读取插件清单")
            Result.success(installedEntry)
        } catch (err: Throwable) {
            Result.failure(err)
        } finally {
            staging.deleteRecursively()
        }
    }

    fun uninstall(pluginId: String) {
        installedMeta.remove(pluginId)
        saveInstalledMeta()
        File(rootDir, pluginId).deleteRecursively()
        emitStates()
    }

    fun isPlannerChecked(key: String): Boolean {
        val raw = prefs.getString(PREF_PLANNER, null) ?: return false
        return runCatching {
            (Json.parseToJsonElement(raw).jsonObject[key] as? JsonPrimitive)?.booleanOrNull == true
        }.getOrDefault(false)
    }

    fun setPlannerChecked(key: String, checked: Boolean) {
        val existing = prefs.getString(PREF_PLANNER, null)?.let {
            runCatching { Json.parseToJsonElement(it).jsonObject }.getOrNull()
        }
        val next = buildJsonObject {
            existing?.forEach { (k, v) -> if (k != key) put(k, v) }
            put(key, checked)
        }
        prefs.edit { putString(PREF_PLANNER, next.toString()) }
    }

    private fun downloadVerified(pluginId: String, spec: PluginFileSpec): ByteArray {
        if (!PluginSpecs.safePluginId(pluginId) || !PluginSpecs.safeRelPath(spec.path)) {
            error("非法插件路径：${spec.path}")
        }
        var lastError: Throwable? = null
        for (base in effectiveFileBases()) {
            val url = "${base.trimEnd('/')}/$pluginId/${spec.path}"
            runCatching {
                val bytes = fetchBounded(url, PluginSpecs.MAX_FILE_BYTES)
                if (bytes.size.toLong() != spec.bytes) {
                    error("文件大小不匹配（期望 ${spec.bytes}B，实际 ${bytes.size}B）")
                }
                val digest = PluginSpecs.sha256Hex(bytes)
                if (digest != spec.sha256.lowercase(Locale.ROOT)) {
                    error("SHA-256 校验失败：${spec.path}")
                }
                return bytes
            }.onFailure { lastError = it }
        }
        throw lastError ?: IllegalStateException("无法下载插件文件：${spec.path}")
    }

    private fun fetchBounded(url: String, maxBytes: Long): ByteArray {
        val req = Request.Builder()
            .url(url)
            .header("User-Agent", "VerbaFolioAndroid/4.3 (+https://github.com/${PluginSpecs.REPOSITORY})")
            .build()
        client.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) error("HTTP ${resp.code}")
            val body = resp.body ?: error("空响应体")
            val stream = body.byteStream()
            val out = java.io.ByteArrayOutputStream()
            val buf = ByteArray(16384)
            var total = 0L
            while (true) {
                val read = stream.read(buf)
                if (read < 0) break
                total += read
                if (total > maxBytes) error("文件超出安全上限")
                out.write(buf, 0, read)
            }
            return out.toByteArray()
        }
    }

    companion object {
        private const val PREF_INSTALLED = "plugins-installed-v1"
        private const val PREF_PLANNER = "plugins-planner-checks-v1"
        private const val PREF_MIRROR = "plugins-mirror-base-v1"
        private const val PREF_HIDDEN_MODULES = "plugins-hidden-modules-v1"
    }
}
