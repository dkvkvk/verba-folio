package io.github.dkvkvk.verbafolio.domain

import kotlinx.serialization.json.*
import java.net.URLEncoder

internal data class VideoTarget(
    val paper: String, val title: String, val section: String = "", val sectionTitle: String = "",
    val uid: String = "", val number: String = ""
) {
    val scopes = buildList {
        if (uid.isNotBlank()) add("q:$uid" to "本题")
        if (section.isNotBlank()) add("s:$paper:$section" to "本大题")
        add("p:$paper" to "整卷")
    }
    fun searchUrl(): String {
        val query = listOf(title.ifBlank { paper }, sectionTitle, if (number.isBlank()) "" else "第" + number + "题", "真题讲解")
            .filter(String::isNotBlank).joinToString(" ")
        return "https://search.bilibili.com/all?keyword=" + URLEncoder.encode(query, "UTF-8").replace("+", "%20")
    }
}

internal data class VideoClip(val bvid: String, val p: Int = 1, val t: Int = 0, val title: String = "", val uploader: String = "") {
    fun url() = "https://www.bilibili.com/video/$bvid/?p=$p&t=$t"
    fun deepLink() = "bilibili://video/$bvid?page=$p&start_progress=" + t * 1000L
    fun mobile() = "https://m.bilibili.com/video/$bvid?p=$p&t=$t"
}

internal data class VideoHit(val key: String, val source: String, val clip: VideoClip)

/** Closed input grammar. Neither the original URL nor tracking fields are saved or opened. */
internal object VideoGuides {
    private val bv = Regex("BV[0-9A-Za-z]{10}")
    private val full = Regex("""https://(?:www|m)\.bilibili\.com/video/(BV[0-9A-Za-z]{10})/?(?:\?([^#]*))?(?:#.*)?""")
    private val short = Regex("""^(?:https?://)?b23\.tv(?:/|$)""", RegexOption.IGNORE_CASE)
    private val duration = Regex("""(?:([0-9]{1,6})h)?(?:([0-9]{1,6})m)?(?:([0-9]{1,6})s)?""")
    private val keyPattern = Regex("""(?:[qp]:.+|s:[^:]+:.+)""")
    private val invalid = Regex("""[\x00-\x1f\x7f\uD800-\uDFFF]""")
    private const val BAD = "分集须为 1–1000，起点须为 0–86400 秒或 1h2m3s 格式。"

    fun parse(source: String): VideoClip {
        val text = source.trim()
        require(!short.containsMatchIn(text)) { "短链接无法直接绑定，请在 B 站复制含 BV 号的完整链接。" }
        if (bv.matches(text)) return VideoClip(text)
        val match = requireNotNull(full.matchEntire(text)?.takeIf {
            text.length <= 4096 && text.none { it.isWhitespace() || it == '\\' || it.code < 32 || it.code == 127 }
        }) { "请输入 BV 号或完整的 B 站 HTTPS 视频链接。" }
        val args = mutableMapOf<String, String>()
        for (pair in match.groupValues[2].split('&')) {
            val key = pair.substringBefore('=')
            if (key !in listOf("p", "t")) continue
            require('=' in pair && key !in args) { "分集或时间参数有误。" }
            args[key] = pair.substringAfter('=')
        }
        val page = args["p"] ?: "1"
        val time = args["t"] ?: "0"
        require(page.matches(Regex("[0-9]{1,4}")) && page.toInt() in 1..1000 && time.isNotEmpty()) { BAD }
        val seconds = if (time.matches(Regex("[0-9]{1,6}"))) time.toLong() else {
            val units = requireNotNull(duration.matchEntire(time)) { BAD }.groupValues.map { it.toLongOrNull() ?: 0L }
            units[1] * 3600 + units[2] * 60 + units[3]
        }
        require(seconds in 0..86400L) { BAD }
        return VideoClip(match.groupValues[1], page.toInt(), seconds.toInt())
    }

    private fun JsonObject.number(key: String): Double? =
        (this[key] as? JsonPrimitive)?.takeUnless { it.isString }?.doubleOrNull
    private fun JsonObject.text(key: String, limit: Int): String? {
        if (key !in this) return ""
        return (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content
            ?.takeIf { it.length <= limit && !invalid.containsMatchIn(it) }
    }
    fun clip(row: JsonObject): VideoClip? {
        val bvid = row.str("bvid").takeIf(bv::matches) ?: return null
        fun whole(key: String, min: Int, max: Int): Int? {
            if (key !in row) return min
            val n = row.number(key) ?: return null
            return n.toInt().takeIf { it in min..max && it.toDouble() == n }
        }
        return VideoClip(bvid, whole("p", 1, 1000) ?: return null, whole("t", 0, 86400) ?: return null,
            row.text("title", 200) ?: return null, row.text("uploader", 100) ?: return null)
    }

    private fun wire(key: String, stamp: Double, value: VideoClip?) = buildJsonObject {
        put("key", key); put("updated_at", stamp); put("deleted", value == null)
        if (value != null) {
            put("bvid", value.bvid); put("p", value.p); put("t", value.t)
            if (value.title.isNotEmpty()) put("title", value.title)
            if (value.uploader.isNotEmpty()) put("uploader", value.uploader)
        }
    }
    internal fun normalize(row: JsonObject): JsonObject? {
        val key = row.text("key", 620)?.takeIf(keyPattern::matches) ?: return null
        val stamp = row.number("updated_at")?.takeIf { it in 0.0..4102444800.0 } ?: return null
        val deleted = (row["deleted"] as? JsonPrimitive)?.takeUnless { it.isString }?.booleanOrNull ?: return null
        return wire(key, stamp, if (deleted) null else clip(row) ?: return null)
    }

    private val rank = compareBy<JsonObject>({ it.num("updated_at") }, { it.str("deleted") }, { it.str("bvid") },
        { it.num("p") }, { it.num("t") }, { it.str("title") }, { it.str("uploader") })
    fun merge(rows: List<JsonObject>): JsonArray = JsonArray(rows.mapNotNull(::normalize)
        .groupBy { it.str("key") }.toSortedMap().values.map { it.maxWith(rank) })

    fun edit(rows: List<JsonObject>, key: String, value: VideoClip?, now: Double): JsonArray {
        val prior = rows.firstOrNull { it.str("key") == key }
        val stamp = maxOf(now, (prior?.num("updated_at") ?: 0.0) + 0.001)
        val saved = if (value != null && prior != null && value.bvid == prior.str("bvid"))
            value.copy(title = prior.str("title"), uploader = prior.str("uploader")) else value
        return merge(rows + requireNotNull(normalize(wire(key, stamp, saved))) { "视频绑定无效。" })
    }

    fun boundKeys(records: JsonObject) = records.rows("videoLinks")
        .filter { it.str("deleted") != "true" && clip(it) != null }.mapTo(mutableSetOf()) { it.str("key") }

    fun hasBinding(keys: Set<String>, item: RevisionItem): Boolean {
        val section = item.record.str("section_id").ifBlank { item.section }
        return "q:${item.uid}" in keys || "s:${item.key}:$section" in keys || "p:${item.key}" in keys
    }

    fun resolve(target: VideoTarget, rows: List<JsonObject>, index: JsonObject): VideoHit? {
        val personal = rows.filterNot { it.str("deleted") == "true" }.associateBy { it.str("key") }
        for ((key, label) in target.scopes) {
            personal[key]?.let(::clip)?.let { return VideoHit(key, "我的绑定 · $label", it) }
        }
        if (index.number("version") != 1.0) return null
        val entry = index.obj("items").obj(target.paper)
        for ((key, label) in target.scopes) {
            val row = when (key.first()) {
                'q' -> entry.obj("questions").obj(target.uid)
                's' -> entry.obj("sections").obj(target.section)
                else -> entry.obj("paper")
            }
            clip(row)?.let { return VideoHit(key, "讲解索引 · $label", it) }
        }
        return null
    }
}
