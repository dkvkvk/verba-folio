package io.github.dkvkvk.verbafolio.domain

import kotlinx.serialization.json.*
import java.time.*
import java.time.temporal.ChronoUnit
import java.util.Locale
import kotlin.math.roundToInt

internal fun localTime(value: String): Long = value.toDoubleOrNull()?.let { (it * 1000).toLong() }
    ?: runCatching { Instant.parse(value).toEpochMilli() }.getOrElse {
        runCatching { LocalDateTime.parse(value.replace(' ', 'T')).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli() }.getOrDefault(0)
    }

internal fun sectionName(uid: String): String = when (uid.substringAfter(':').trimStart(':').substringBefore(':')) {
    "listening" -> "听力"
    "cloze" -> if ("kaoyan" in uid) "完形填空" else "选词填空"
    "matching" -> if ("kaoyan" in uid) "阅读新题型" else "段落匹配"
    "reading1", "reading2", "reading" -> "仔细阅读"
    else -> "其他客观题"
}

internal class ActivityDay(val date: LocalDate) {
    var words = 0
    var minutes = 0
    var answers = 0
    var correct = 0
    var chars = 0
    var drafts = 0
    var added = 0
    var mastered = 0
    var finished = false
    val scores = mutableListOf<Double>()
    val weak = mutableMapOf<String, Int>()
    val level get() = when (words + answers * 2 + (chars + 19) / 20 + minutes) {
        0 -> 0
        in 1..9 -> 1
        in 10..29 -> 2
        else -> 3
    }
    val detail get() = "$date · 背词 $words · 做题 $answers · 写译 $chars 字 · 专注 $minutes 分钟"
    fun answer(uid: String, right: Boolean) {
        answers++
        if (right) correct++ else weak.merge(sectionName(uid), 1, Int::plus)
    }
}

internal fun activityDays(archive: JsonObject, today: LocalDate = LocalDate.now(), count: Int = 90): List<ActivityDay> {
    val days = (count - 1 downTo 0).associate { val d = today.minusDays(it.toLong()); d to ActivityDay(d) }
    fun at(time: String) = days[Instant.ofEpochMilli(localTime(time)).atZone(ZoneId.systemDefault()).toLocalDate()]
    val snapshot = archive.obj("snapshot")
    val records = archive.obj("web_records")
    val daily = snapshot.obj("vocab_study").obj("daily_stats")
    for ((date, day) in days) daily.obj(date.toString()).values.filterIsInstance<JsonObject>().forEach {
        day.words += (it.num("words") + it.num("reviews")).toInt()
        day.minutes += it.num("focus_minutes").toInt()
    }
    for (row in records.rows("attempts")) {
        if (row.str("chosen").isBlank()) continue
        val day = at(row.str("submitted_at")) ?: continue
        day.answer(row.str("uid"), row.str("is_correct") in listOf("1", "true"))
        if (row.str("round_finished") == "true") day.finished = true
    }
    for (row in snapshot.obj("study").rows("sessions")) {
        val day = at(row.str("submitted_at")) ?: continue
        val result = runCatching { Json.parseToJsonElement(row.str("result_json")).jsonObject }.getOrNull() ?: continue
        val details = result.obj("detail")
        if (details.isEmpty()) {
            day.answers += (result.num("correct") + result.num("wrong")).toInt()
            day.correct += result.num("correct").toInt()
        }
        for ((uid, value) in details) {
            val verdict = (value as? JsonObject)?.str("verdict")
            if (verdict == "correct" || verdict == "wrong") day.answer(uid, verdict == "correct")
        }
        if (result.num("correct") + result.num("wrong") > 0) day.finished = true
    }
    for (row in records.rows("compositions")) {
        val text = row.str("draft").filterNot(Char::isWhitespace)
        if (text.isEmpty()) continue
        val day = at(row.str("updated_at")) ?: continue
        day.chars += text.codePointCount(0, text.length)
        day.drafts++
        if (row.containsKey("selfScore")) day.scores.add(row.num("selfScore"))
        if (at(row.str("completed_at")) == day) day.finished = true
    }
    for (row in snapshot.rows("vocabulary")) {
        at(row.str("added_at"))?.let { it.added++ }
        if (row.num("stage") >= 3) at(row.str("mastered_at"))?.let { it.mastered++ }
    }
    return days.values.toList()
}

internal fun weeklyMarkdown(days: List<ActivityDay>, causes: List<CauseCount> = emptyList()): String {
    val week = days.takeLast(7)
    val answers = week.sumOf { it.answers }
    val correct = week.sumOf { it.correct }
    val scores = week.flatMap { it.scores }
    val mean = if (scores.isEmpty()) "—" else "%.1f".format(Locale.ROOT, scores.average())
    val rate = if (answers == 0) "—" else "${(100.0 * correct / answers).roundToInt()}%（$correct/$answers）"
    val weak = week.flatMap { it.weak.entries }.groupBy { it.key }.mapValues { it.value.sumOf { e -> e.value } }
        .entries.sortedWith(compareByDescending<Map.Entry<String, Int>> { it.value }.thenBy { it.key }).take(3)
    val focus = weak.firstOrNull()?.key
    return """
        # 备考周报 · ${week.first().date} 至 ${week.last().date}

        - 活跃 ${week.count { it.level > 0 }} / 7 天 · 背词 ${week.sumOf { it.words }} 次 · 专注 ${week.sumOf { it.minutes }} 分钟
        - 客观题正确率 $rate
        - 薄弱题型 Top 3（按错题数） · ${weak.joinToString("、") { "${it.key} ${it.value} 题" }.ifEmpty { "暂无" }}
        - 写译 ${week.sumOf { it.drafts }} 次 · 平均自评 $mean
        - 新增词汇 ${week.sumOf { it.added }} · 掌握词汇 ${week.sumOf { it.mastered }}

        ## 下周建议

        ${if (focus != null) "优先重做${focus}错题，隔天再测 5 题。" else "每天完成词卡目标，安排一次限时小测。"}
    """.trimIndent() + if (causes.isEmpty()) "" else causes.take(3)
        .joinToString("\n", "\n\n## 错因防坑 Top 3 · 累计已标注错题\n\n") { "- " + it.reminder }
}

internal data class WidgetStatus(val words: Int, val goal: Int, val streak: Int, val target: String, val finished: Boolean) {
    val silent get() = words >= goal || finished
}

internal fun widgetStatus(archive: JsonObject, goal: Int, target: String, today: LocalDate = LocalDate.now()): WidgetStatus {
    val days = activityDays(archive, today, 366)
    val day = days.last()
    val streak = days.asReversed().drop(if (day.level == 0) 1 else 0).takeWhile { it.level > 0 }.size
    val left = runCatching { ChronoUnit.DAYS.between(today, LocalDate.parse(target)) }.getOrNull()
    val label = when {
        left == null -> "待复盘 ${Review.mistakes(archive).count { !it.mastered }} 题"
        left < 0 -> "考试已结束"
        left == 0L -> "今日考试"
        else -> "距考试 $left 天"
    }
    return WidgetStatus(day.words, goal, streak, label, day.finished)
}

internal data class DrillItem(val source: RevisionItem, val question: Question, val title: String, val context: String, val sectionId: String = question.section)

internal fun selectDrill(archive: JsonObject, exam: String, types: Set<String>, strategy: String, count: Int,
    examOf: (String) -> String?, cause: String = "", priorityCause: String? = null,
    load: (String) -> Paper?): List<DrillItem> {
    val last = mutableMapOf<String, Long>()
    fun track(uid: String, time: String) { last.merge(uid, localTime(time), ::maxOf) }
    val records = archive.obj("web_records")
    records.rows("attempts").filter { it.str("chosen").isNotEmpty() }.forEach { track(it.str("uid"), it.str("submitted_at")) }
    records.rows("mastery").forEach { track(it.str("uid"), it.str("updated_at")) }
    val study = archive.obj("snapshot").obj("study")
    study.rows("wrong_book").forEach { track(it.str("uid"), it.str("updated_at").ifBlank { it.str("last_wrong_at") }) }
    study.rows("sessions").forEach { row ->
        val answers = runCatching { Json.parseToJsonElement(row.str("answers_json")).jsonObject }.getOrNull()
        answers?.keys?.forEach { track(it, row.str("submitted_at")) }
    }
    val cache = mutableMapOf<String, Paper?>()
    val tagged = records.obj("mistakeTags")
    return Review.mistakes(archive).asSequence().filter {
        (cause.isEmpty() || MistakeTags.read(tagged, it.uid)?.tags?.contains(cause) == true) &&
        (exam.isEmpty() || examOf(it.key) == exam) && (types.isEmpty() || sectionName(it.uid) in types) &&
            (strategy != "仅待攻克错题" || !it.mastered)
    }.sortedWith(compareBy<RevisionItem> {
        when {
            priorityCause != null -> if (MistakeTags.read(tagged, it.uid)?.tags?.contains(priorityCause) == true) 0 else 1
            strategy == "久未复习优先" -> 0
            else -> -it.errors
        }
    }
        .thenBy { last[it.uid] ?: 0 }.thenBy { it.uid }).mapNotNull { source ->
        if (!cache.containsKey(source.key)) cache[source.key] = load(source.key)
        val paper = cache[source.key] ?: return@mapNotNull null
        val part = paper.parts.firstOrNull { section -> section.items.any { it.uid == source.uid } } ?: return@mapNotNull null
        val q = part.items.first { it.uid == source.uid }
        if (q.answer.isNullOrBlank() || q.options.isEmpty()) return@mapNotNull null
        DrillItem(source, q, paper.header.title, if (part.type == "listening") paper.transcript else part.passages.joinToString("\n") { it.text }, part.id)
    }.take(count).toList()
}
