package io.github.dkvkvk.verbafolio.data

import android.content.Context
import java.util.concurrent.CancellationException
import io.github.dkvkvk.verbafolio.domain.str
import io.github.dkvkvk.verbafolio.domain.Word
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.InputStream
import java.net.URI
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

@Serializable
data class Track(val filename: String, val url: String, val bytes: Long, val duration: Double, val sha256: String)
@Serializable
data class TrackManifest(val version: Int, val tracks: Map<String, Track>, val defaultBase: String = "") {
    fun find(path: String?): Track? = tracks[path?.replace('\\', '/')]
}
@Serializable
data class Book(val id: String, val name: String, val length: Int, val url: String) {
    // Uncompressed JSON sizes at the pinned dictionary revision, for offline estimates.
    val bytes: Long get() = when (id) {
        "CET4_T" -> 499501L
        "CET6_T" -> 481442L
        "KaoYan_3_T" -> 694848L
        "KaoYan_2024" -> 786996L
        "xinghuoqiaoji_4" -> 551289L
        "xinghuoqiaoji_6" -> 1620008L
        "Level4luan_2_T" -> 832667L
        "Level8luan_2_T" -> 2513478L
        "IELTS_3_T" -> 676470L
        "TOEFL_3_T" -> 814216L
        "Oxford5000" -> 3826372L
        "common5000" -> 600325L
        else -> 0L
    }
}

object Sources {
    const val MAX_TRACK_BYTES = 32L * 1024 * 1024
    const val PAGES = "https://dkvkvk.github.io/verba-folio/"
    const val RELEASE = "https://github.com/dkvkvk/verba-folio/releases/download/cet-content-v1.5.0/"
    val mirrors = listOf("https://gh-proxy.com/", "https://ghfast.top/")
    private val filename = Regex("[a-z0-9-]+\\.m4a")
    fun https(raw: String): URI {
        val uri = URI(raw)
        require(uri.scheme.equals("https", true) && uri.host != null && uri.rawUserInfo == null && uri.fragment == null &&
            uri.port != 0 && raw.none { it.isWhitespace() || it == '\\' })
        return uri
    }
    fun audio(track: Track, defaultBase: String = "", preference: String = ""): List<String> {
        require(filename.matches(track.filename) && track.bytes in 1L..MAX_TRACK_BYTES && track.duration > 0)
        val upstream = https(track.url)
        require(upstream.host.equals("github.com", true) && upstream.path.endsWith("/" + track.filename) && upstream.query == null)
        val roots = listOf(preference, defaultBase).mapNotNull { raw ->
            runCatching {
                val url = https(raw.trim())
                require(url.query == null)
                raw.trim().trimEnd('/') + "/" + track.filename
            }.getOrNull()
        }
        return (roots + (PAGES + "content/audio/" + track.filename) + mirrors.map { it + track.url } + track.url).distinct()
    }
}

class Assets(
    private val context: Context,
    private val http: OkHttpClient = OkHttpClient.Builder().connectTimeout(7, TimeUnit.SECONDS)
        .readTimeout(15, TimeUnit.SECONDS).followSslRedirects(false).build()
) {
    val json = Json { ignoreUnknownKeys = true }
    private val smallRequests = http.newBuilder().callTimeout(18, TimeUnit.SECONDS).build()
    private val cache = File(context.filesDir, "study-assets").also { it.mkdirs() }
    private fun parseManifest(raw: String): TrackManifest {
        val parsed = json.decodeFromString<TrackManifest>(raw)
        val embedded = json.decodeFromString<TrackManifest>(asset("listening-manifest.json"))
        require(parsed.version == 1 && parsed.tracks == embedded.tracks)
        return parsed
    }
    private val manifestFile = File(cache, "listening-manifest.json")
    @Volatile private var updatedManifest: TrackManifest? = null
    private val initialManifest by lazy {
        runCatching { parseManifest(manifestFile.readText()) }.getOrElse {
            json.decodeFromString<TrackManifest>(asset("listening-manifest.json"))
        }
    }
    val manifest: TrackManifest get() = updatedManifest ?: initialManifest

    fun refreshManifest() {
        if (System.currentTimeMillis() - manifestFile.lastModified() < TimeUnit.DAYS.toMillis(1)) return
        val raw = read(Sources.PAGES + "listening-manifest.json", 512 * 1024)
        updatedManifest = parseManifest(raw.decodeToString())
        writeAtomic(manifestFile, raw)
    }

    val books by lazy { json.decodeFromString<List<Book>>(asset("dicts-catalog.json")) }
    fun asset(name: String): String = context.assets.open(name).bufferedReader().use { it.readText() }
    fun cachedAudio(track: Track): File? = audioFile(track).takeIf { it.isFile && it.length() == track.bytes }
    fun verifiedAudio(track: Track): File? {
        val file = audioFile(track)
        if (!file.isFile) return null
        if (file.length() == track.bytes && sha256(file) == track.sha256) return file
        file.delete()
        return null
    }
    internal fun audioFile(track: Track): File {
        require(Regex("[a-z0-9-]+\\.m4a").matches(track.filename) && Regex("[a-f0-9]{64}").matches(track.sha256))
        return File(cache, track.sha256 + "-" + track.filename)
    }
    fun saveAudio(track: Track, source: String, progress: (Float) -> Unit): File {
        val candidates = (listOf(source).filter { runCatching { Sources.https(it) }.isSuccess } + Sources.audio(track, manifest.defaultBase)).distinct()
        return download(audioFile(track), candidates, track.bytes, track.sha256, progress)
    }
    fun bankArchive(progress: (Float) -> Unit): File {
        val url = Sources.RELEASE + BANK_NAME
        return download(File(cache, BANK_NAME), listOf(url) + Sources.mirrors.map { it + url }, BANK_SIZE, BANK_HASH, progress)
    }
    // WorkManager may run this job on a metered connection or with no network at all.
    internal fun installPending(id: String): File {
        if (id == BANK) return download(bankFile, emptyList(), BANK_SIZE, BANK_HASH) {}
        val track = manifest.tracks.values.firstOrNull { it.filename == id }
            ?: error("本地素材不可用，请重新下载。")
        return download(audioFile(track), emptyList(), track.bytes, track.sha256) {}
    }

    fun pronunciation(word: String): File {
        val normalized = word.trim().take(160)
        require(normalized.isNotEmpty())
        val key = MessageDigest.getInstance("SHA-256").digest(normalized.toByteArray()).joinToString("") { "%02x".format(it.toInt() and 255) }
        val file = File(cache, "word-$key.mp3")
        if (file.isFile) return file
        val encoded = java.net.URLEncoder.encode(normalized, "UTF-8")
        val bytes = read("https://dict.youdao.com/dictvoice?audio=$encoded&type=2", 512 * 1024)
        require(bytes.size >= 100)
        writeAtomic(file, bytes)
        return file
    }
    val bankFile get() = File(cache, BANK_NAME)
    private fun savedSize(file: File) = if (file.isFile) file.length() else 0L

    private fun stagedResource(id: String, label: String, file: File, expected: Long): Resource {
        val final = savedSize(file)
        val part = savedSize(File(file.path + ".part"))
        val restart = savedSize(File(file.path + ".restart"))
        val complete = expected > 0 && final == expected
        val pending = when {
            complete && id == BANK -> expected
            expected > 0 && restart == expected -> expected
            part in 1L..expected -> part
            else -> 0L
        }
        return Resource(id, label, expected, if (id != BANK && complete) final else 0L,
            pending, final + part + restart)
    }

    internal fun bankResource(installed: Long = 0L): Resource {
        val stored = stagedResource(BANK, "全部真题与题图", bankFile, BANK_SIZE)
        return stored.copy(installed = installed, occupied = installed + stored.occupied)
    }

    internal fun audioResource(track: Track, label: String) =
        stagedResource(track.filename, label, audioFile(track), track.bytes)

    fun bankPartial() = bankResource().partial
    internal fun pendingBytes(file: File, expected: Long) = stagedResource("", "", file, expected).partial
    fun dictionaryFile(book: Book) = File(cache, "dict-" + book.id + ".json")
    fun voices() = cache.listFiles().orEmpty().filter { it.name.startsWith("word-") && it.extension == "mp3" }

    val coreWords by lazy {
        asset("words.tsv").lineSequence().mapNotNull { line ->
            val fields = line.split('\t')
            fields.firstOrNull()?.takeIf { it.isNotBlank() }?.let { Word(it, fields.getOrElse(1) { "" },
                fields.getOrElse(2) { "" }, fields.getOrElse(3) { "" }) }
        }.toList()
    }

    // Reading and offline review must never trigger a silent dictionary download.
    @Volatile private var lookupCache: Pair<List<Long>, Map<String, Word>>? = null
    @Synchronized
    fun localDictionary(): Map<String, Word> {
        val files = books.map { dictionaryFile(it).lastModified() }
        lookupCache?.let { if (it.first == files) return it.second }
        val index = mutableMapOf<String, Word>()
        fun add(words: List<Word>) {
            words.forEach { word -> index.putIfAbsent(io.github.dkvkvk.verbafolio.domain.Practice.wordKey(word.term), word) }
        }
        add(coreWords)
        books.filter { dictionaryFile(it).isFile }.forEach { book ->
            runCatching { add(parseDictionary(book, dictionaryFile(book).readText())) }
        }
        lookupCache = files to index
        return index
    }

    private fun parseDictionary(book: Book, raw: String): List<Word> =
        Json.parseToJsonElement(raw).jsonArray.mapNotNull { entry ->
            val row = entry.jsonObject
            val name = row.str("name").ifBlank { row.str("word") }
            val trans = row["trans"]
            val meaning = if (trans is JsonArray) trans.filterIsInstance<JsonPrimitive>().joinToString("；") { it.content } else row.str("trans")
            name.takeIf { it.isNotBlank() }?.let { Word(it, meaning, row.str("usphone"), row.str("ukphone")) }
        }.also { require(it.size == book.length) { "词书条数校验失败。" } }

    fun dictionary(book: Book, progress: (Float) -> Unit = {}): List<Word> {
        require(Regex("[A-Za-z0-9_-]+").matches(book.id))
        val file = dictionaryFile(book)
        if (file.isFile) runCatching { return parseDictionary(book, file.readText()) }
            .onFailure { file.delete() }
        val upstream = Sources.https(book.url)
        val parts = upstream.path.trimStart('/').split('/')
        require(upstream.host == "raw.githubusercontent.com" && parts.size == 6 && parts.take(2) == listOf("RealKai42", "qwerty-learner"))
        val cdn = "https://cdn.jsdelivr.net/gh/RealKai42/qwerty-learner@" + parts[2] + "/public/dicts/" + book.id + ".json"
        for (url in listOf(Sources.PAGES + "content/dicts/" + book.id + ".json", book.url, cdn)) {
            try {
                val raw = read(url, 12 * 1024 * 1024, progress).decodeToString().removePrefix("\uFEFF")
                val parsed = parseDictionary(book, raw)
                val bytes = raw.encodeToByteArray()
                OfflineStorage.requireSpace(context, cache, bytes.size.toLong())
                writeAtomic(file, bytes)
                return parsed
            } catch (cancel: CancellationException) {
                throw cancel
            } catch (error: Exception) {
                if (OfflineStorage.isFull(error)) throw error
                // Only transport or content errors might improve at the next source.
            }
        }
        error("词书暂时无法加载，请联网后重试。")
    }

    internal fun read(url: String, max: Int, progress: (Float) -> Unit = {}): ByteArray {
        Sources.https(url)
        return smallRequests.newCall(Request.Builder().url(url).build()).execute().use { response ->
            check(response.isSuccessful)
            val buffer = java.io.ByteArrayOutputStream()
            val body = checkNotNull(response.body)
            val length = body.contentLength()
            body.byteStream().copyBounded(buffer, max.toLong()) {
                progress(if (length > 0) (it.toFloat() / length).coerceAtMost(1f) else -1f)
            }
            buffer.toByteArray()
        }
    }
    internal fun download(file: File, urls: List<String>, size: Long, hash: String, progress: (Float) -> Unit): File {
        val part = File(file.path + ".part")
        val restart = File(file.path + ".restart")
        fun publish(verified: File): File {
            if (verified != file) {
                try {
                    move(verified, file)
                } catch (error: java.io.IOException) {
                    throw OfflinePublishException(error)
                }
            }
            part.delete()
            restart.delete()
            return file
        }
        // A process kill or a failed rename may leave a complete, recoverable download.
        for (candidate in listOf(file, part, restart)) {
            if (candidate.isFile && candidate.length() == size && sha256(candidate) == hash) {
                return publish(candidate)
            }
        }
        if (part.length() >= size) part.delete()
        restart.delete()
        if (urls.isEmpty()) {
            // A full-size cache entry failed its digest. Otherwise the next scan would offer
            // another offline install forever. Keep any shorter, resumable .part untouched.
            if (file.isFile && file.length() == size) file.delete()
            error("本地素材不完整或校验失败，请重新下载。")
        }
        var failure: Exception? = null
        var verified: File? = null
        for (url in urls) {
            try {
                Sources.https(url)
                if (part.length() >= size) part.delete()
                val offset = part.length()
                OfflineStorage.requireSpace(context, file.parentFile!!, size - offset)
                val request = Request.Builder().url(url).header("Accept-Encoding", "identity")
                if (offset > 0) request.header("Range", "bytes=$offset-")
                val received = http.newCall(request.build()).execute().use { response ->
                    val append = response.code == 206 && response.header("Content-Range") == "bytes $offset-${size - 1}/$size"
                    check(response.code == 200 || append) { "下载响应无效。" }
                    check(response.header("Content-Type")?.contains("text/html") != true)
                    val already = if (append) offset else 0L
                    val length = response.body?.contentLength() ?: -1L
                    check(length <= 0 || length == size - already) { "响应大小不匹配。" }
                    // If the mirror ignores Range, writing directly to .part would erase a usable
                    // checkpoint before the replacement can be downloaded and hash-verified.
                    val outputFile = if (offset > 0 && !append) restart else part
                    if (outputFile == restart) OfflineStorage.requireSpace(context, file.parentFile!!, size)
                    java.io.FileOutputStream(outputFile, append).use { output ->
                        response.body!!.byteStream().copyBounded(output, size - already) {
                            progress((already + it).toFloat() / size.coerceAtLeast(1))
                        }
                    }
                    outputFile
                }
                if (received.length() == size) {
                    if (sha256(received) == hash) {
                        verified = received
                        break
                    }
                    received.delete()
                    failure = java.io.IOException("文件校验未通过。")
                } else failure = java.io.IOException("文件传输中断。")
            } catch (cancel: CancellationException) {
                throw cancel
            } catch (error: Exception) {
                if (OfflineStorage.isFull(error)) throw error
                failure = error
            } finally {
                if (verified == null) restart.delete()
            }
        }
        // A local rename failure must not trigger another mirror or discard verified bytes.
        return publish(verified ?: throw IllegalStateException("下载未完成，可重试或选择本地素材。", failure))
    }
    companion object {
        const val BANK_NAME = "cet-question-bank-v1.5.0.zip"
        const val BANK_SIZE = 29_740_142L
        const val BANK_HASH = "df22ad30d792bbf79d9b4db9b84a49571b7930663e50cfb380df3834d11e07cc"
        fun writeAtomic(file: File, bytes: ByteArray) {
            val temp = File.createTempFile("incoming-", ".part", file.parentFile)
            try {
                temp.writeBytes(bytes)
                move(temp, file)
            } finally { temp.delete() }
        }

        fun move(from: File, to: File) {
            Files.move(from.toPath(), to.toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
        }
        fun sha256(file: File): String = MessageDigest.getInstance("SHA-256").let { digest ->
            file.inputStream().buffered().use { input ->
                val buffer = ByteArray(65536)
                while (true) {
                    val size = input.read(buffer)
                    if (size < 0) break
                    digest.update(buffer, 0, size)
                }
            }
            digest.digest().joinToString("") { "%02x".format(it.toInt() and 255) }
        }
        fun InputStream.copyBounded(output: java.io.OutputStream, limit: Long, progress: (Long) -> Unit = {}) {
            var bytes = 0L
            val buffer = ByteArray(65536)
            while (true) {
                val read = read(buffer)
                if (read < 0) break
                bytes += read
                require(bytes <= limit) { "文件超过大小上限。" }
                output.write(buffer, 0, read)
                progress(bytes)
            }
        }
    }
}
