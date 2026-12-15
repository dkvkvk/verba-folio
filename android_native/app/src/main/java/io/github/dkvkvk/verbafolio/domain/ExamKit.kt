package io.github.dkvkvk.verbafolio.domain

import java.time.LocalDate
import java.util.UUID
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*
import kotlin.math.roundToInt

internal val examDimensions = listOf("审题切题", "结构连贯", "词汇丰富", "句式多样", "语法准确")
internal fun examName(key: String) = when (key) { "cet4" -> "四级"; "cet6" -> "六级"; else -> "考研" }
internal fun examStages(exam: String) = if (exam == "kaoyan") listOf("整卷" to 10800) else
    listOf("写作" to 1800, "听力" to if (exam == "cet4") 1500 else 1800, "阅读与翻译" to 4200)

/** Resolve the original section on demand. Frequency ids in synced cards aren't question ids. */
internal fun Paper.sourceUid(sentence: String): String {
    val whitespace = Regex("\\s+")
    val text = sentence.trim().trim('…').trim().replace(whitespace, " ")
    if (text.isBlank()) return ""
    fun matches(value: String) = value.replace(whitespace, " ").contains(text)
    for (part in parts) for (question in part.items) {
        if (matches(question.stem) || question.options.any { matches(it.label) }) return question.uid
    }
    val source = parts.find { part ->
        part.passages.any { matches(it.text) } || (part.type == "listening" && matches(transcript))
    }
    return source?.items?.firstOrNull()?.uid.orEmpty()
}

internal fun Paper.examReady(): Boolean {
    if (header.exam !in setOf("cet4", "cet6", "kaoyan") || parts.any { part ->
        part.items.isEmpty() || (part.type != "writing" && part.type != "translation" &&
            part.items.any { it.options.isEmpty() || it.answer.isNullOrBlank() })
    }) return false
    val sizes = parts.groupBy { it.type }.mapValues { (_, parts) -> parts.sumOf { it.items.size } }
    if ("writing" !in sizes || "translation" !in sizes) return false
    return if (header.exam == "kaoyan") "reading1" in sizes else
        sizes["listening"] == 25 && sizes["matching"] == 10 && sizes["cloze"] == 10 &&
            sizes.getOrDefault("reading1", 0) + sizes.getOrDefault("reading2", 0) == 10
}

/** Wall-clock deadlines survive process death. An automatic transition never gifts time to the next section. */
@Serializable
internal data class ExamCheckpoint(
    val key: String, val exam: String, val since: Long = System.currentTimeMillis(),
    val id: String = UUID.randomUUID().toString(), val played: Boolean = false, val resumed: Boolean = false,
    val used: List<Int> = emptyList(), val answers: Map<String, String> = emptyMap(),
    val drafts: Map<String, String> = emptyMap(),
) {
    val phase get() = used.size
    val done get() = phase >= examStages(exam).size
    fun allows(type: String) = !done && (exam == "kaoyan" || phase == when (type) {
        "writing" -> 0
        "listening" -> 1
        else -> 2
    })
    fun remaining(now: Long): Long {
        val duration = examStages(exam).getOrNull(phase)?.second ?: return 0
        return (duration * 1000L - (now - since).coerceAtLeast(0)).coerceAtLeast(0)
    }
    fun advance(now: Long, early: Boolean = false): ExamCheckpoint {
        if (done || !early && remaining(now) > 0) return this
        val elapsed = examStages(exam)[phase].second * 1000L - remaining(now)
        return copy(since = since + elapsed, used = used + (elapsed / 1000.0).roundToInt()).advance(now)
    }
    fun consume(now: Long) = if (played || exam == "kaoyan" || !allows("listening") || remaining(now) <= 0) null
        else copy(played = true)

    fun result(paper: Paper, now: Double) = buildJsonObject {
        put("id", id); put("paper_key", key); put("exam", exam); put("resumed", resumed)
        put("used", JsonArray(used.map { JsonPrimitive(it) }))
        put("answers", JsonObject(answers.mapValues { JsonPrimitive(it.value) }))
        put("drafts", JsonObject(drafts.mapValues { JsonPrimitive(it.value) }))
        put("submitted_at", now); put("updated_at", now); put("objective", objective(paper, answers))
    }
}

internal fun objective(paper: Paper, answers: Map<String, String>? = null): Double {
    var audio = 0
    var cents = 0
    for (part in paper.parts) for (q in part.items) {
        if (q.options.isEmpty()) continue
        if (part.type == "listening") audio++
        if (answers != null && (q.answer.isNullOrBlank() || answers[q.uid] != q.answer)) continue
        cents += when {
            paper.header.exam == "kaoyan" -> if (part.type == "cloze") 50 else 200
            part.type == "cloze" -> 355
            part.type == "matching" || part.type == "listening" && audio <= 15 -> 710
            else -> 1420
        }
    }
    return cents / 100.0
}

private fun assessed(row: JsonObject): List<Triple<String, Int?, Int>> {
    val grad = row.str("exam") == "kaoyan"
    val translation = if (!grad) 10650 else if (row.str("paper_key").endsWith("-2")) 1500 else 1000
    val writing = if (grad) 4000 - translation else 10650
    fun weighted(field: String, cap: Int): Int? {
        val values = row.items(field)
        if (values.size != 5) return null
        val scores = values.mapNotNull { (it as? JsonPrimitive)?.intOrNull?.takeIf { n -> n in 0..3 } }
        return scores.takeIf { it.size == 5 }?.let { it.sum() * cap }
    }
    return listOf(Triple("写作", weighted("writing", writing), writing),
        Triple("翻译", weighted("translation", translation), translation))
}

internal fun estimatedTotal(row: JsonObject): Double? {
    val weighted = assessed(row).map { it.second ?: return null }.sum()
    return ((row.num("objective")*100).roundToInt() + (weighted+7)/15)/100.0
}

internal data class SectionScore(val name: String, val points: Double?, val maximum: Double)
internal fun breakdown(paper: Paper?, row: JsonObject): List<SectionScore> = buildList {
    if (paper != null) {
        val grad = paper.header.exam == "kaoyan"
        val first = if (grad) "cloze" else "listening"
        val choices = row.obj("answers").mapValues { (_, v) -> (v as? JsonPrimitive)?.content.orEmpty() }
        listOf(if (grad) "完形" else "听力", "阅读").forEachIndexed { index, name ->
            val section = paper.copy(parts = paper.parts.filter { (it.type == first) == (index == 0) })
            add(SectionScore(name, objective(section, choices), objective(section)))
        }
    }
    for ((label, value, cap) in assessed(row)) {
        add(SectionScore(label, value?.let { ((it + 7) / 15) / 100.0 }, cap / 100.0))
    }
}

@Serializable
internal data class ExamTerm(val term: String, val meaning: String, val usphone: String, val ukphone: String,
    val years: Map<String,Int>, val count: Int, val paper_key: String, val year: String, val example: String)

internal fun JsonObject.knownTerm() = num("stage") >= 3 || str("mastered") == "true" || str("cleared") == "true"

internal fun knownWords(cards: List<JsonObject>, study: JsonObject): Set<String> = buildSet {
    cards.filter { it.knownTerm() }.mapTo(this) { Practice.wordKey(it.str("term")) }
    study.obj("cleared").forEach { (key, value) ->
        if (value is JsonObject && value["value"] == JsonPrimitive(true)) add(Practice.wordKey(key))
    }
}

internal fun frequency(entries: List<ExamTerm>, cards: List<JsonObject>, years: Int, minimum: Int, unknown: Boolean,
    year: Int = LocalDate.now().year, study: JsonObject = JsonObject(emptyMap())): List<ExamTerm> {
    val known = knownWords(cards, study)
    return entries.mapNotNull { row ->
        if (unknown && row.term in known) return@mapNotNull null
        val hits = if (years == 0) row.years else row.years.filterKeys { it.take(4).toInt() in year-years+1..year }
        val total = hits.values.sum()
        if (total >= minimum.coerceAtLeast(1)) row.copy(count = total, years = hits) else null
    }.sortedWith(compareByDescending<ExamTerm> { it.count }.thenBy { it.term })
}
