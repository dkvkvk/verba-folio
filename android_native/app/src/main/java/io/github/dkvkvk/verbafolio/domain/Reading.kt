package io.github.dkvkvk.verbafolio.domain

import kotlinx.serialization.json.*
import java.util.UUID

/** Portable personal-paper JSON. A reading has no synthetic question, attempt or score. */
@ConsistentCopyVisibility
data class Reading private constructor(val id: String, val title: String, val level: String, val body: String,
    val translation: String, val category: String) {
    val key get() = "custom-$id"
    val words = wordCount(body)
    val summary get() = listOf(category, "$words 词", "约 " + (words + 179) / 180 + " 分钟")
        .filter(String::isNotBlank).joinToString(" · ")
    fun paper() = Paper(PaperHeader(0, key, level, title, null),
        listOf(Part("reading", "reading", title, emptyList(), listOf(Passage(body, 0)))), "", this)

    fun wire() = buildJsonObject {
        put("id", id)
        put("title", title)
        put("level", level)
        put("reading_only", true)
        putJsonArray("passages") { addJsonObject { put("title", ""); put("text", body) } }
        putJsonArray("questions") {}
        put("translation", translation)
        put("category", category)
    }

    companion object {
        private val word = Regex("""[A-Za-z]+(?:['’-][A-Za-z]+)*""")
        private val safeId = Regex("[a-z0-9][a-z0-9_-]{0,63}")
        fun wordCount(text: String) = word.findAll(text).count()
        fun create(title: String, body: String, level: String, translation: String = "", category: String = "",
                   id: String = "reading-" + UUID.randomUUID()): Reading {
            require(safeId.matches(id) && level in setOf("cet4", "cet6", "kaoyan")) { "篇目标识或考试类别无效。" }
            fun clean(text: String, max: Int, name: String): String {
                val value = text.trim()
                require(value.codePointCount(0, value.length) <= max && '\u0000' !in value) { "$name 不得超过 $max 字符或包含空字符。" }
                return value
            }
            val caption = clean(title, 160, "标题")
            require(caption.isNotEmpty()) { "请填写标题。" }
            // Treat pasted text as text, never as HTML. Keep English hyphens and apostrophes intact.
            val text = clean(body, 40000, "正文").lineSequence().map(String::trim)
                .filter(String::isNotBlank).joinToString("\n\n")
            require(word.containsMatchIn(text)) { "请粘贴英文正文。" }
            return Reading(id, caption, level, clean(text, 40000, "排版后的正文"),
                clean(translation.lineSequence().map(String::trim).filter(String::isNotBlank).joinToString("\n\n"),
                    40000, "译文"), clean(category, 64, "分类"))
        }

        fun parse(row: JsonObject): Reading {
            require(row["reading_only"] == JsonPrimitive(true) && row.items("passages").size == 1 &&
                row["questions"] == JsonArray(emptyList()) && row.items("tasks").isEmpty()) { "请导入无试题的英文短文 JSON。" }
            fun JsonObject.value(key: String, optional: Boolean = false): String {
                if (optional && key !in this) return ""
                val value = get(key) as? JsonPrimitive
                require(value != null && value.isString) { "短文字段 $key 无效。" }
                return value.content
            }
            val passage = row.rows("passages").singleOrNull() ?: error("短文正文缺失。")
            return create(row.value("title"), passage.value("text"), row.value("level"),
                row.value("translation", true), row.value("category", true), row.value("id").lowercase())
        }
    }
}
