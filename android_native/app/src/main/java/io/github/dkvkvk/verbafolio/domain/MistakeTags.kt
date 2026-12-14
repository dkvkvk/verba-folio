package io.github.dkvkvk.verbafolio.domain

import kotlinx.serialization.json.*
import kotlin.math.roundToInt

internal fun String.limitCharacters(limit: Int): String =
    if (length <= limit || codePointCount(0, length) <= limit) this else substring(0, offsetByCodePoints(0, limit))

internal data class Cause(val id: String, val label: String, val tip: String)
internal data class CauseCount(val cause: Cause, val count: Int, val total: Int) {
    val percent get() = (count * 100.0 / total).roundToInt()
    val reminder get() = cause.label + "（$count 题）：" + cause.tip
}

internal data class MistakeTag(val uid: String, val tags: List<String>, val note: String, val time: Long) {
    val deleted get() = tags.isEmpty()
    fun wire() = buildJsonObject {
        put("uid", uid)
        put("tags", JsonArray(tags.map(::JsonPrimitive)))
        put("note", note)
        put("updated_at", time)
        put("deleted", deleted)
    }
}

/** This optional dictionary uses epoch milliseconds, not the older attempts' seconds. */
internal object MistakeTags {
    val causes = listOf(
        Cause("location", "定位偏差", "先圈题干关键词，再回到原文核对上下句。"),
        Cause("syntax", "长难句误解", "先找主谓宾，括起从句后再看修饰关系。"),
        Cause("polysemy", "熟词僻义", "把选中的释义代回原句，检查搭配是否自然。"),
        Cause("distractor", "干扰项/偷换概念", "对照原句核查主语、范围和因果关系。"),
        Cause("careless", "审题粗心", "圈出否定词与限定词，提交前再读一次题干。"),
        Cause("listening", "听力连读/走神", "按意群重听漏掉的片段，跟读后再盲听。")
    )
    private val order = compareBy<MistakeTag>({ it.time }, { it.deleted }, { it.tags.joinToString(",") + "\n" + it.note })

    fun make(uid: String, tags: Collection<String>, note: String, time: Long): MistakeTag {
        val ids = causes.map(Cause::id).filter { it in tags }.take(3)
        return MistakeTag(uid, ids, if (ids.isEmpty()) "" else note.trim().limitCharacters(120), time)
    }

    fun read(rows: JsonObject, uid: String): MistakeTag? {
        val obj = rows[uid] as? JsonObject ?: return null
        if (uid.isBlank() || uid.length > 300 || obj["uid"] != JsonPrimitive(uid)) return null
        if ("tags" in obj && obj["tags"] !is JsonArray) return null
        if ("note" in obj && (obj["note"] as? JsonPrimitive)?.isString != true) return null
        if ("deleted" in obj && obj["deleted"] != JsonPrimitive(true) && obj["deleted"] != JsonPrimitive(false)) return null
        fun invalid(value: String) = value.codePoints().anyMatch { it == 0 || it in 0xd800..0xdfff }
        if (invalid(uid) || invalid(obj.str("note"))) return null
        val stamp = obj["updated_at"] as? JsonPrimitive ?: return null
        val time = stamp.longOrNull ?: return null
        if (stamp.isString || time !in 0L..9_007_199_254_740_991L) return null
        val deleted = obj["deleted"] == JsonPrimitive(true)
        val tags = if (deleted) emptyList() else obj.items("tags").mapNotNull { (it as? JsonPrimitive)?.contentOrNull }
        return make(uid, tags, obj.str("note"), time).takeIf { it.deleted == deleted }
    }

    fun merge(x: JsonObject, y: JsonObject) = buildJsonObject {
        for (uid in (x.keys + y.keys).sorted()) {
            listOfNotNull(read(x, uid), read(y, uid)).maxWithOrNull(order)?.let { put(uid, it.wire()) }
        }
    }

    fun counts(archive: JsonObject, mistakes: List<RevisionItem> = Review.mistakes(archive)): List<CauseCount> {
        val rows = archive.obj("web_records").obj("mistakeTags")
        if (rows.isEmpty()) return emptyList()
        val tagged = mistakes.mapNotNull { read(rows, it.uid)?.takeUnless(MistakeTag::deleted) }
        return causes.map { cause -> CauseCount(cause, tagged.count { cause.id in it.tags }, tagged.size) }
            .filter { it.count > 0 }.sortedByDescending { it.count }
    }
}
