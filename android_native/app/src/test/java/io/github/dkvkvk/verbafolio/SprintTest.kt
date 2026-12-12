package io.github.dkvkvk.verbafolio.domain

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import java.time.*

class SprintTest {
    private val today = LocalDate.of(2026, 12, 12)
    private val now = today.atTime(12, 0).atZone(ZoneId.systemDefault()).toEpochSecond()
    private val archive = Json.parseToJsonElement("""
        {"snapshot":{"format":"cet-lan-snapshot-1","vocabulary":[{"term":"dog","added_at":$now,"mastered_at":$now,"stage":3}],
          "vocab_study":{"daily_stats":{"$today":{"a":{"words":3,"focus_minutes":5},"b":{"reviews":2}},"${today.minusDays(1)}":{"a":{"words":4}}}},
          "study":{"sessions":[{"submitted_at":"$today 09:00:00","result_json":"{\"correct\":1,\"wrong\":0}"}]}},
         "web_records":{"attempts":[
          {"uid":"cet4:cloze:1","chosen":"A","is_correct":0,"submitted_at":$now},
          {"uid":"cet4:cloze:1","chosen":"B","is_correct":0,"submitted_at":${now+1}},
          {"uid":"cet6:listening:2","chosen":"B","is_correct":0,"submitted_at":${now-86400}}],
          "mastery":[{"uid":"cet4:cloze:1","resolved":true,"updated_at":${now+2}}],
          "compositions":[{"updated_at":$now,"draft":"hi 你","selfScore":8}]}}
    """).jsonObject

    @Test fun rankingAndFilters() {
        fun select(order: String, exam: String = "", types: Set<String> = emptySet()) =
            selectDrill(archive, exam, types, order, 5, { it }) { key ->
                val section = if (key == "cet4") "cloze" else "listening"
                val number = if (key == "cet4") 1 else 2
                val q = Question("$key:$section:$number", number, section, "", "", "", "C", "", listOf(Option("C", "test")))
                Paper(PaperHeader(1, key, key, key, null), listOf(Part(section, section, "", listOf(q))), "")
            }.map { it.source.key }
        assertEquals(listOf("cet4", "cet6"), select("高频错题优先"))
        assertEquals("cet6", select("久未复习优先").first())
        assertEquals(listOf("cet6"), select("仅待攻克错题"))
        assertTrue(select("高频错题优先", "cet6", setOf("选词填空")).isEmpty())
    }
    @Test fun calendarAndWeeklyReport() {
        val days = activityDays(archive, today)
        assertEquals(90, days.size)
        assertEquals(today.minusDays(89), days.first().date)
        assertEquals(5, days.last().words)
        assertEquals(3, days.last().answers)
        assertEquals(3, days.last().chars)
        assertEquals(5, days.last().minutes)
        assertEquals(2, days.last().level)
        val report = weeklyMarkdown(days)
        listOf("25%", "平均自评 8.0", "选词填空 2 题", "新增词汇 1", "掌握词汇 1").forEach { assertTrue(report, it in report) }
    }
    @Test fun reminderRecognizesCompletedPracticeAndIgnoresDrafts() {
        fun quiet(records: String) = widgetStatus(Json.parseToJsonElement(
            """{"web_records":$records}""").jsonObject, 20, "", today).silent
        assertFalse(quiet("""{"compositions":[{"draft":"notes","updated_at":$now}]}"""))
        assertTrue(quiet("""{"compositions":[{"draft":"notes","updated_at":$now,"completed_at":$now}]}"""))
        assertTrue(quiet("""{"attempts":[{"uid":"cet6:cloze:26","chosen":"A","is_correct":1,"submitted_at":$now,"round_finished":true}]}"""))
        assertFalse(quiet("""{"attempts":[{"uid":"cet6:cloze:26","chosen":"","is_correct":0,"submitted_at":$now,"round_finished":true}]}"""))
    }
    @Test fun widgetAndQuietDays() {
        val status = widgetStatus(archive, 10, "", today)
        assertEquals("待复盘 1 题", status.target)
        assertEquals(2, status.streak)
        assertEquals(5, status.words)
        assertTrue(status.silent)
        assertTrue(status.copy(finished = false, goal = 5).silent)
        assertFalse(status.copy(finished = false).silent)
        assertEquals("距考试 2 天", widgetStatus(archive, 10, today.plusDays(2).toString(), today).target)
    }
}
