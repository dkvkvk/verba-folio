package io.github.dkvkvk.verbafolio.domain

import kotlinx.serialization.json.*

/** Only the last location lives outside the normal archive, never draft text or media. */
internal data class StudyPoint(val key: String, val uid: String, val number: Int, val audio: Boolean, val at: Long) {
    fun encode() = buildJsonObject {
        put("key", key); put("uid", uid); put("number", number); put("audio", audio); put("at", at)
    }.toString()

    companion object {
        fun read(raw: String?): StudyPoint? = runCatching {
            val row = Json.parseToJsonElement(raw ?: return null).jsonObject
            StudyPoint(row.str("key"), row.str("uid"), row.num("number").toInt(), row.str("audio") == "true",
                row.str("at").toLong()).takeIf { it.key.length in 1..512 && it.uid.length <= 512 &&
                    it.number in 0..9999 && it.at >= 0 }
        }.getOrNull()
    }
}

internal data class StudyContinuation(
    val key: String, val uid: String, val title: String, val detail: String, val button: String,
    val writing: Boolean = false,
)

internal fun JsonObject.unfinishedDraft() = str("uid").isNotBlank() && str("paper_key").isNotBlank() &&
    str("draft").isNotBlank() && str("deleted") != "true" && num("completed_at") <= 0 &&
    (this["selfScore"] == null || this["selfScore"] == JsonNull)

internal fun studyContinuation(
    exam: String, position: StudyPoint?, previous: String, drafts: List<JsonObject>,
    header: (String) -> PaperHeader?, audioMillis: (String) -> Long,
): StudyContinuation? {
    val paper = position?.let { header(it.key) }?.takeIf { it.exam == exam }
    val draft = drafts.filter { row -> row.unfinishedDraft() &&
        row.str("exam").ifEmpty { header(row.str("paper_key"))?.exam.orEmpty() } == exam
    }.maxByOrNull { it.num("updated_at") }
    if (draft != null && (paper == null || draft.num("updated_at") * 1000 >= (position?.at ?: 0))) {
        val key = draft.str("paper_key")
        val label = if (draft.str("type") == "translation") "翻译草稿" else "写作草稿"
        return StudyContinuation(key, draft.str("uid"), header(key)?.title ?:
            if (draft.str("customPrompt").isNotBlank()) "自拟题目" else "写译工坊", label, "继续写译", true)
    }
    val recent = paper ?: header(previous)?.takeIf { it.exam == exam } ?: return null
    val point = position?.takeIf { it.key == recent.key }
    if (point?.audio == true) {
        val seconds = audioMillis(recent.key).coerceAtLeast(0) / 1000
        val time = (seconds / 60).toString().padStart(2, '0') + ":" + (seconds % 60).toString().padStart(2, '0')
        return StudyContinuation(recent.key, point.uid, recent.title, "听力 · " + time, "继续听力")
    }
    val detail = if (point != null && point.number > 0) "上次做到第 ${point.number} 题" else "上次研习篇目"
    return StudyContinuation(recent.key, point?.uid.orEmpty(), recent.title, detail, if (point == null) "继续" else "继续答题")
}
