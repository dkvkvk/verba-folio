package io.github.dkvkvk.verbafolio.domain

import io.github.dkvkvk.verbafolio.BuildConfig
import kotlinx.serialization.json.*
import java.math.BigDecimal
import java.security.MessageDigest
import java.util.Base64

internal data class CloudSummary(val local: Int, val remote: Int, val result: Int, val added: Int,
                                 val updated: Int, val deleted: Int, val conflicts: Int, val remoteDeleted: Int) {
    val description get() = "本机 $local 条 · 云端 $remote 条 · 合并后 $result 条\n" +
        "本机新增 $added 条，更新 $updated 条，删除 $deleted 条。云端删除 $remoteDeleted 条。相同记录有差异的共 $conflicts 条。\n" +
        "本机会把当前学习档案合并到此账号。请确认这些记录属于你。"
}

internal data class RestoreItem(val field: String, val key: String, val row: JsonObject) {
    val description get() = CloudArchive.labels[field] + " · " +
        listOf("term", "meaning", "uid", "paper_key", "draft", "note", "text", "key", "id")
            .map(row::str).filter(String::isNotBlank).joinToString(" · ").take(220)
}

/** Client-side comparison only. The service never receives this digest or the decrypted archive. */
internal object CloudArchive {
    val labels = mapOf("vocabulary" to "词卡", "compositions" to "写译", "highlights" to "高亮",
        "notes" to "笔记", "videoLinks" to "视频", "mastery" to "掌握状态", "examSims" to "模考",
        "mistakeTags" to "错因", "bookmarks" to "收藏", "attempts" to "作答")
    private val native = listOf("sessions", "wrong_book", "favorites", "notes", "text_marks", "manual_fixes")
    private val wordDefaults = buildJsonObject {
        for (name in listOf("stage", "due", "reviewed_at", "wrong_count", "updated_at")) put(name, 0)
        put("meaning", ""); putJsonArray("contexts") {}; putJsonArray("tags") {}; putJsonObject("letter_mistakes") {}
    }
    private val causeDefaults = buildJsonObject { put("note", ""); put("deleted", false) }

    fun validate(doc: JsonObject): JsonObject {
        val snap = doc.obj("snapshot")
        val progress = snap["vocab_study"] ?: doc["vocab_study"]
        val known = setOf("format", "lan_format", "snapshot", "client", "user", "web_records", "updated_at", "version", "vocab_study")
        val supported = BuildConfig.VERSION_NAME.split('.').map(String::toInt)
        val incoming = (if ("version" in doc) doc.str("version") else BuildConfig.VERSION_NAME)
            .split('.').map { it.toIntOrNull() ?: -1 }
        require(doc.str("format") == SyncMerge.FORMAT && doc.keys.all { it in known } &&
            snap.keys.all { it in setOf("format", "vocabulary", "vocab_study", "study") } &&
            doc.obj("web_records").keys.all { it in labels && it != "vocabulary" } &&
            (progress == null || progress is JsonObject &&
                progress.keys.all { it in setOf("settings", "book_progress", "daily_stats", "cleared") }) &&
            incoming.size == supported.size && incoming.all { it >= 0 } &&
            (incoming.zip(supported).firstOrNull { it.first != it.second }?.let { it.first < it.second } != false)
        ) { "档案含未知版本或字段，请先升级。" }
        return ArchiveHealth.localBackup(doc)
    }

    private fun rows(doc: JsonObject?, field: String): List<JsonObject> {
        if (doc == null) return emptyList()
        return when (field) {
            "vocabulary" -> doc.obj("snapshot").rows(field)
            "mistakeTags" -> doc.obj("web_records").obj(field).values.filterIsInstance<JsonObject>()
            else -> doc.obj("web_records").rows(field)
        }
    }

    private fun canonical(value: JsonElement): JsonElement = when (value) {
        is JsonObject -> JsonObject(value.toSortedMap().mapValues { canonical(it.value) })
        is JsonArray -> JsonArray(value.map(::canonical))
        is JsonPrimitive -> if (value.isString || value.booleanOrNull != null || value == JsonNull) value
            else JsonPrimitive(BigDecimal(value.content).stripTrailingZeros())
    }

    private fun comparable(field: String, row: JsonObject): JsonElement = canonical(when (field) {
        "vocabulary" -> JsonObject(wordDefaults + row)
        "mistakeTags" -> JsonObject(causeDefaults + row)
        "sessions" -> JsonObject(row - setOf("id", "paper_id"))
        "wrong_book" -> JsonObject(row - "session_id")
        else -> row
    })

    fun digest(doc: JsonObject?): String {
        if (doc == null) return ""
        val hash = MessageDigest.getInstance("SHA-256")
        fun add(value: String) {
            hash.update(value.toByteArray())
            hash.update(0.toByte())
        }
        fun group(field: String, rows: List<JsonObject>) {
            add(field)
            rows.map { comparable(field, it).toString() }.sorted().forEach(::add)
        }
        labels.keys.forEach { group(it, rows(doc, it)) }
        val snapshot = doc.obj("snapshot")
        native.forEach { group(it, snapshot.obj("study").rows(it)) }
        val progress = snapshot["vocab_study"] as? JsonObject ?: doc.obj("vocab_study")
        add(canonical(JsonObject(progress.filterValues { it !is JsonObject || it.isNotEmpty() })).toString())
        return Base64.getEncoder().encodeToString(hash.digest())
    }

    private fun index(doc: JsonObject?, field: String) = rows(doc, field).associateBy { row ->
        fun key(vararg names: String) = JsonArray(names.map { row[it] ?: JsonNull }).toString()
        when (field) {
            "vocabulary" -> Practice.wordKey(row.str("term"))
            "videoLinks" -> row.str("key")
            "examSims" -> row.str("id")
            "highlights" -> key("paper_key", "id")
            "compositions" -> key("paper_key", "uid")
            "bookmarks" -> row.str("uid").ifBlank { row.str("paper_key") + "::" + row.str("q_no") }
            "attempts" -> key("uid", "submitted_at", "chosen")
            else -> row.str("uid").ifBlank { row.str("paper_key") }
        }
    }
    private val JsonObject?.live get() = this != null && str("deleted") != "true"

    fun changes(local: JsonObject, remote: JsonObject?, merged: JsonObject): CloudSummary {
        var left = 0; var right = 0; var total = 0
        var added = 0; var updated = 0; var deleted = 0; var conflicts = 0; var remoteDeleted = 0
        for (field in labels.keys) {
            val a = index(local, field); val b = index(remote, field); val m = index(merged, field)
            left += a.values.count { it.live }; right += b.values.count { it.live }; total += m.values.count { it.live }
            for ((key, row) in m) {
                val old = a[key]
                if (old.live && !row.live) deleted++
                if (b[key].live && !row.live) remoteDeleted++
                if (!old.live && row.live) added++
                if (old != null && old.live && row.live && comparable(field, old) != comparable(field, row)) updated++
                if (old != null && key in b && comparable(field, old) != comparable(field, b.getValue(key))) conflicts++
            }
        }
        return CloudSummary(left, right, total, added, updated, deleted, conflicts, remoteDeleted)
    }

    fun options(past: JsonObject, current: JsonObject) = (labels.keys - "attempts").flatMap { field ->
        val now = index(current, field)
        fun content(row: JsonObject) = comparable(field, JsonObject(row - "updated_at"))
        index(past, field).mapNotNull { (key, row) ->
            if (row.live && now[key]?.let(::content) != content(row)) RestoreItem(field, key, row) else null
        }
    }

    fun recover(current: JsonObject, option: RestoreItem): JsonObject {
        val (field, key, row) = option
        val ms = field == "mistakeTags"
        val existing = index(current, field)[key]
        val prev = existing?.num("updated_at") ?: 0.0
        val stamp = maxOf((System.currentTimeMillis() / if (ms) 1 else 1000).toDouble(), prev + 1, row.num("updated_at") + 1)
        require(stamp <= if (ms) 9007199254740991.0 else 4102444800.0) { "记录时间异常，无法安全恢复。" }
        val fresh = buildJsonObject {
            row.forEach(::put)
            // Legacy live notes and bookmarks omit the deleted flag. Override the tombstone explicitly.
            if (existing?.str("deleted") == "true") put("deleted", false)
            put("updated_at", kotlin.math.ceil(stamp).toLong())
        }
        val patch = buildJsonObject {
            put("format", SyncMerge.FORMAT)
            putJsonObject("snapshot") {
                put("format", SyncMerge.SNAPSHOT)
                put("study", JsonNull)
                putJsonArray("vocabulary") { if (field == "vocabulary") add(fresh) }
            }
            putJsonObject("web_records") {
                if (ms) putJsonObject(field) { put(key, fresh) }
                else if (field != "vocabulary") putJsonArray(field) { add(fresh) }
            }
        }
        return SyncMerge.merge(current, validate(patch))
    }
}
