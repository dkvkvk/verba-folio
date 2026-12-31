package io.github.dkvkvk.verbafolio

import io.github.dkvkvk.verbafolio.domain.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class StudyContinuationTest {
    private val paper = PaperHeader(1, "p6", "cet6", "六级卷", "listen.mp3")
    private val point = StudyPoint(paper.key, "q9", 9, false, 50250L)
    private fun resume(position: StudyPoint?, vararg drafts: JsonObject, exam: String = "cet6") =
        studyContinuation(exam, position, paper.key, drafts.toList(), { key -> paper.takeIf { it.key == key } }) { 83598L }

    private fun draft(time: Double, edit: JsonObjectBuilder.() -> Unit = {}) = buildJsonObject {
        put("paper_key", "custom"); put("uid", "essay"); put("type", "writing")
        put("exam", "cet6"); put("updated_at", time); put("draft", "My essay")
        edit()
    }

    @Test fun positionSurvivesReopenAndStaysInItsOwnExam() {
        assertEquals(point, StudyPoint.read(point.encode()))
        assertNull(StudyPoint.read("{broken"))
        assertNull(StudyPoint.read(point.copy(key = "").encode()))
        assertNull(resume(point, exam = "cet4"))
        assertEquals("q9", resume(point, draft(50.1))?.uid)
        assertEquals("上次做到第 9 题", resume(point)?.detail)
        assertEquals("听力 · 01:23", resume(point.copy(audio = true))?.detail)
        assertEquals("", resume(point.copy(key = "gone"))?.uid)
    }

    @Test fun onlyNewerUnfinishedDraftInCurrentExamWins() {
        val result = resume(point, draft(51.0), draft(52.0) { put("uid", "done"); put("completed_at", 52) },
            draft(53.0) { put("uid", "other"); put("exam", "cet4") })
        assertTrue(result!!.writing)
        assertEquals("custom", result.key)
        assertEquals("essay", result.uid)
        assertEquals("q9", resume(point, draft(54.0) { put("selfScore", 0) },
            draft(55.0) { put("deleted", true) }, draft(56.0) { put("draft", " ") })?.uid)
        assertEquals("继续", resume(null)?.button)
    }
}
