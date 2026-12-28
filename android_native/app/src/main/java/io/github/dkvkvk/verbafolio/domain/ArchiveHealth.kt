package io.github.dkvkvk.verbafolio.domain

import kotlinx.serialization.json.*

internal data class ArchiveChange(val label: String, val added: Int, val updated: Int, val removed: Int) {
    val summary get() = "$label · 新增 $added · 更新 $updated" + if (removed > 0) "（含移除 $removed）" else ""
}

internal data class ImportPreview(
    val before: JsonObject,
    val merged: JsonObject,
    val changes: List<ArchiveChange>,
    val otherChanges: List<ArchiveChange>,
    val source: String = ""
)

/** Shares the same logical keys and conflict resolution as the real backup merge. */
internal object ArchiveHealth {
    private fun groups(data: JsonObject): Map<String, Map<*, JsonObject>> {
        val records = data.obj("web_records")
        val mastery = records.rows("mastery").associateBy { it.str("uid") }
        // Legacy peers could renumber a desktop mark without changing its span.
        val highlights = records.rows("highlights").associateBy { listOf("web", it.str("paper_key"), it.str("id")) } +
            data.obj("snapshot").obj("study").rows("text_marks").associate {
                listOf("desktop", SyncMerge.markKey(it)) to JsonObject(it - "id")
            }
        return linkedMapOf(
            "词卡" to data.obj("snapshot").rows("vocabulary").associate {
                Practice.wordKey(it.str("term")) to JsonObject(it + ("reviewed_at" to JsonPrimitive(it.num("reviewed_at"))))
            },
            "错题" to Review.mistakes(data).associate { item ->
                item.uid to buildJsonObject {
                    put("mastered", item.mastered)
                    put("errors", item.errors)
                    put("last", item.record.str("submitted_at").ifBlank { item.record.str("last_wrong_at") })
                    put("mastery", mastery[item.uid] ?: JsonNull)
                }
            },
            "错因标注" to records.obj("mistakeTags").keys.associateWith { records.obj("mistakeTags").obj(it) },
            "写译习作" to records.rows("compositions").associateBy { it.str("paper_key") to it.str("uid") },
            "全真模考" to records.rows("examSims").associateBy { it.str("id") },
            "视频绑定" to records.rows("videoLinks").associateBy { it.str("key") },
            "高亮摘抄" to highlights
        )
    }

    fun overview(data: JsonObject) = groups(data).map { (label, rows) ->
        val count = rows.values.count { row -> row.str("deleted") != "true" && when (label) {
            "错题" -> row.str("mastered") != "true"
            "写译习作" -> row.str("draft").isNotBlank()
            else -> true
        } }
        (if (label == "错题") "待攻克错题" else label) to count
    }

    internal fun localBackup(raw: JsonObject): JsonObject {
        val incoming = when (raw.str("format")) {
            "cet6-backup" -> buildJsonObject {
                put("format", SyncMerge.SNAPSHOT)
                put("study", raw)
                putJsonArray("vocabulary") {}
            }
            "cet-practice-qt-backup" -> JsonObject(raw + ("format" to JsonPrimitive(SyncMerge.SNAPSHOT)))
            else -> raw
        }
        SyncMerge.validate(incoming)
        val snap = if (incoming.str("format") == SyncMerge.FORMAT) incoming.obj("snapshot") else incoming
        fun JsonObject.text(key: String) = (this[key] as? JsonPrimitive)?.isString == true
        fun JsonObject.hasId(key: String) = text(key) && str(key).isNotBlank()
        val study = snap["study"]
        if (study != null && study != JsonNull) {
            require(study is JsonObject && study.str("format") == "cet6-backup" && study["version"] == JsonPrimitive(1)) {
                "桌面练习记录格式无效。"
            }
            for (field in listOf("sessions", "wrong_book", "favorites", "notes", "manual_fixes", "text_marks")) {
                if (field == "text_marks" && field !in study) continue
                require(study[field] is JsonArray && study.items(field).all { row ->
                    row is JsonObject && when (field) {
                        "sessions" -> row.text("paper_key") && (row["id"] as? JsonPrimitive)?.intOrNull?.let { it > 0 } == true
                        "text_marks" -> true
                        else -> row.hasId("uid")
                    }
                }) { "桌面练习记录 $field 格式无效。" }
            }
        }
        require(snap.items("vocabulary").all { word ->
            word is JsonObject && word.hasId("term") && ("meaning" !in word || word.text("meaning")) &&
                listOf("stage", "due", "updated_at", "reviewed_at").all { field ->
                    field !in word || (!word.text(field) && word.num(field, Double.NaN).isFinite())
                } && ("contexts" !in word || word["contexts"] is JsonArray && word.items("contexts").all { context ->
                    context is JsonObject && context.hasId("uid") && context.hasId("paper_key") && context.hasId("sentence")
                })
        }) { "词卡格式无效，未更改学习档案。" }
        require("web_records" !in incoming || incoming["web_records"] is JsonObject) { "作答或标注记录格式无效。" }
        val records = incoming.obj("web_records")
        require(records.rows("attempts").all { it.hasId("uid") && it.text("chosen") } &&
            records.rows("mastery").all {
                it.hasId("uid") && !it.text("resolved") && (it["resolved"] as? JsonPrimitive)?.booleanOrNull != null
            } &&
            records.rows("compositions").all { it.hasId("uid") && it.hasId("paper_key") && it.text("draft") } &&
            records.rows("highlights").all { it.hasId("paper_key") && it.hasId("id") } &&
            records.rows("videoLinks").all { VideoGuides.normalize(it) != null } &&
            records.rows("notes").all { (it.hasId("uid") || it.hasId("paper_key")) && it.text("note") } &&
            records.rows("bookmarks").all { it.hasId("uid") || it.hasId("paper_key") }
        ) { "作答或标注记录格式无效。" }
        return incoming
    }

    private fun details(data: JsonObject): Map<String, Map<*, JsonObject>> {
        val records = data.obj("web_records")
        return linkedMapOf(
            "掌握状态" to records.rows("mastery").associateBy { it.str("uid") },
            "作答记录" to records.rows("attempts").associateBy { Triple(it.str("uid"), it.num("submitted_at"), it.str("chosen")) },
            "笔记" to records.rows("notes").associateBy { it.str("uid").ifBlank { it.str("paper_key") } },
            "收藏" to records.rows("bookmarks").associateBy {
                it.str("uid").ifBlank { it.str("paper_key") + "::" + it.str("q_no") }
            }
        )
    }

    private fun compare(original: Map<String, Map<*, JsonObject>>, result: Map<String, Map<*, JsonObject>>) =
        result.map { (label, rows) ->
            val old = original.getValue(label)
            val added = rows.count { (key, row) -> key !in old && row.str("deleted") != "true" }
            val updated = rows.count { (key, row) -> key in old && old[key] != row }
            val removed = rows.count { (key, row) -> key in old && old[key]?.str("deleted") != "true" && row.str("deleted") == "true" }
            ArchiveChange(label, added, updated, removed)
        }
    fun preview(before: JsonObject, raw: JsonObject): ImportPreview {
        val merged = SyncMerge.merge(before, localBackup(raw))
        val changes = compare(groups(before), groups(merged))
        val extras = compare(details(before), details(merged)).filter { it.added + it.updated > 0 }
        return ImportPreview(before, merged, changes, extras)
    }
}
