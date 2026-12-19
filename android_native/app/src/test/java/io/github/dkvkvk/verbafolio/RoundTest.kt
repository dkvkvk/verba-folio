package io.github.dkvkvk.verbafolio

import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.luminance
import io.github.dkvkvk.verbafolio.domain.*
import io.github.dkvkvk.verbafolio.ui.folioColors
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import kotlin.random.Random

internal fun roundArchive(words: List<String> = listOf("address"), records: JsonObjectBuilder.() -> Unit = {}): JsonObject =
    buildJsonObject {
        put("format", SyncMerge.FORMAT)
        putJsonObject("snapshot") {
            put("format", SyncMerge.SNAPSHOT)
            putJsonArray("vocabulary") {
                words.forEachIndexed { index, term ->
                    addJsonObject { put("term", term); put("meaning", "处理"); put("due", index); put("updated_at", 20) }
                }
            }
        }
        put("web_records", buildJsonObject(records))
    }

class RoundTest {
    private val chunks = (1..20).map { Chunk("id$it", "word$it", "polysemy", "平常", "考试", "Context", setOf("cet6")) }
    private val source = fullPaper("cet4")
    private val paper = source.copy(parts = source.parts.map { it.copy(passages = listOf(Passage("Some text", 0))) })

    @Test fun durationCapsDueCardsAndOnlyOffersUnseenPolysemyWhenNothingIsDue() {
        val archive = roundArchive(chunks.map { it.expr })
        for (minutes in listOf(10, 15, 20)) {
            val cards = SmartRound.cards(archive.obj("snapshot"), minutes, 100, chunks, "cet6")
            assertEquals(minutes - 5, cards.size)
            assertEquals("word1", cards.first().word.term)
            assertTrue(cards.all { it.chunk == null })
            val extra = SmartRound.cards(roundArchive(listOf("word1")).obj("snapshot"), minutes, -1, chunks, "cet6", Random(3))
            assertEquals(minutes - 5, extra.distinctBy { it.word.term }.size)
            assertTrue(extra.all { it.chunk != null && it.word.term != "word1" })
        }
        assertEquals(2, SmartRound.cards(archive.obj("snapshot"), 20, 1, chunks, "cet6").size)
        assertTrue(SmartRound.cards(SyncMerge.empty.obj("snapshot"), 20, 1, chunks, "cet4").isEmpty())
        assertThrows(IllegalArgumentException::class.java) { SmartRound.cards(archive, 30, 1, chunks, "cet6") }
    }

    @Test fun unresolvedTopCauseOldestFirstAndLatestUnfinishedDraft() {
        val archive = roundArchive {
            putJsonArray("attempts") {
                for (i in 1..5) addJsonObject {
                    put("paper_key", "p"); put("uid", "reading1:$i"); put("chosen", "B"); put("answer", "A")
                    put("submitted_at", if (i == 4) 2 else i + 2)
                }
            }
            putJsonArray("mastery") { addJsonObject { put("uid", "reading1:1"); put("resolved", true); put("updated_at", 9) } }
            putJsonObject("mistakeTags") {
                for (i in listOf(1, 3, 4)) put("reading1:$i", MistakeTags.make("reading1:$i", listOf("syntax"), "", 9).wire())
            }
            putJsonArray("compositions") {
                for (i in 1..4) addJsonObject {
                    put("uid", "draft$i"); put("draft", "Writing $i"); put("updated_at", i)
                    if (i == 3) put("completed_at", 4)
                    if (i == 4) put("selfScore", 0)
                }
            }
        }
        val result = SmartRound.plan(archive, 10, "cet4", chunks, {
            mapOf("draft2" to buildJsonObject { put("prompt", "A topic") })
        }, listOf("other"), emptyMap(), emptyMap(), { emptyList() }) { if (it == "p") paper else null }
        assertEquals(listOf("reading1:4", "reading1:3"), result.mistakes.map { it.question.uid })
        assertEquals("长难句误解", result.cause)
        val focus = result.focus as RoundFocus.Draft
        assertEquals("Writing 2", focus.record.str("draft"))
        assertEquals("A topic", focus.prompt)
    }

    @Test fun partialReadingBeatsFreshSectionsOnPreviouslySubmittedPaperEvenWhenOffline() {
        fun plan(keys: List<String>) = SmartRound.plan(SyncMerge.empty, 15, "cet4", emptyList(), { emptyMap() }, keys,
            mapOf("done" to mapOf("reading1:1" to "A"), "partial" to mapOf("reading2:3" to "B")),
            mapOf("done" to setOf("reading1")), { emptyList() }) { key ->
            if (key == "missing") null else paper.copy(header = paper.header.copy(key = key))
        }
        val focus = plan(listOf("missing", "fresh", "done", "partial")).focus as RoundFocus.PracticePart
        assertEquals("partial", focus.paper.header.key)
        assertEquals("reading2", focus.part.id)
        assertEquals("B", focus.answers["reading2:3"])
        assertEquals("reading2", (plan(listOf("done")).focus as RoundFocus.PracticePart).part.id)
        assertTrue((plan(listOf("missing")).focus as RoundFocus.ReadingText).body.isNotEmpty())
    }

    @Test fun previewReflectsActualMergeWithoutCountingIdenticalOlderOrDeletedRows() {
        fun incoming(time: Int, removed: Boolean) = roundArchive(listOf("address", "issue")) {
            putJsonArray("attempts") {
                addJsonObject { put("uid", "p:1"); put("chosen", "B"); put("answer", "A"); put("submitted_at", 1) }
            }
            putJsonArray("mastery") { addJsonObject { put("uid", "p:1"); put("updated_at", time); put("resolved", removed) } }
            putJsonObject("mistakeTags") {
                put("p:1", MistakeTags.make("p:1", if (removed) emptyList() else listOf("syntax"), "", time.toLong()).wire())
            }
            putJsonArray("compositions") {
                addJsonObject { put("paper_key", "p"); put("uid", "q"); put("draft", "draft $time"); put("updated_at", time) }
            }
            putJsonArray("highlights") { addJsonObject { put("id", "h"); put("paper_key", "p"); put("updated_at", time); put("deleted", removed) } }
        }
        val first = ArchiveHealth.preview(roundArchive(), incoming(2, false))
        assertEquals(listOf(1, 1, 1, 1, 0, 0, 1), first.changes.map { it.added })
        assertTrue(first.changes.all { it.updated == 0 })
        assertEquals(listOf(2, 1, 1, 1, 0, 0, 1), ArchiveHealth.overview(first.merged).map { it.second })
        val next = ArchiveHealth.preview(first.merged, incoming(3, true))
        assertEquals(listOf(0, 0, 1, 0, 0, 0, 1), next.changes.map { it.removed })
        assertTrue(next.changes.last().summary.contains("含移除 1"))
        assertEquals(listOf(0, 1, 1, 1, 0, 0, 1), next.changes.map { it.updated })
        assertEquals(listOf(2, 0, 0, 1, 0, 0, 0), ArchiveHealth.overview(next.merged).map { it.second })
        assertEquals(SyncMerge.merge(first.merged, incoming(3, true)), next.merged)
        assertTrue(ArchiveHealth.preview(next.merged, incoming(2, false)).changes.all { it.added + it.updated == 0 })
        assertEquals(1, ArchiveHealth.preview(SyncMerge.empty, roundArchive().obj("snapshot")).changes.first().added)
        assertThrows(IllegalArgumentException::class.java) { ArchiveHealth.preview(first.merged, roundArchive(listOf(""))) }
        assertThrows(IllegalArgumentException::class.java) { ArchiveHealth.preview(first.merged, JsonObject(emptyMap())) }
    }

    @Test fun legacyDesktopMarksSurviveRenumberingAndInvalidFilesAreRejected() {
        val legacy = buildJsonObject {
            put("format", "cet6-backup")
            put("version", 1)
            for (key in listOf("favorites", "sessions", "notes", "wrong_book", "manual_fixes")) putJsonArray(key) {}
            putJsonArray("text_marks") {
                addJsonObject {
                    put("id", 10); put("paper_key", "p"); put("text", "Some text"); put("created_at", "2024-04-05 06:07:08")
                }
            }
        }
        val oldQt = JsonObject(roundArchive().obj("snapshot") + mapOf(
            "format" to JsonPrimitive("cet-practice-qt-backup"), "study" to legacy))
        val preview = ArchiveHealth.preview(SyncMerge.empty, oldQt)
        assertEquals(listOf(1, 0, 0, 0, 0, 0, 1), preview.changes.map { it.added })
        val again = ArchiveHealth.preview(preview.merged, legacy)
        assertTrue(again.changes.all { it.added + it.updated == 0 })
        assertEquals(1, ArchiveHealth.overview(again.merged).last().second)
        val uuid = "3b59b97a-48f0-4388-a6e4-3afc56cac450"
        val mark = legacy.rows("text_marks").single()
        val validMark = JsonObject(mark + ("id" to JsonPrimitive(uuid)))
        val modern = JsonObject(legacy + ("text_marks" to JsonArray(listOf(validMark))))
        val restored = ArchiveHealth.preview(again.merged, modern)
        assertEquals(uuid, restored.merged.obj("snapshot").obj("study").rows("text_marks").single().str("id"))
        assertEquals(restored.merged, ArchiveHealth.preview(restored.merged, legacy).merged)
        val malformed = roundArchive { putJsonArray("highlights") { addJsonObject { put("id", "bad") } } }
        for (bad in listOf(malformed, JsonObject(legacy - "sessions"), JsonObject(oldQt + ("study" to JsonPrimitive("bad"))))) {
            assertThrows(IllegalArgumentException::class.java) { ArchiveHealth.preview(preview.merged, bad) }
        }
    }

    @Test fun notesAndBookmarksAreVisibleEvenWhenAllSevenHeadlineCountsStayUnchanged() {
        val onlyNotes = roundArchive(emptyList()) {
            putJsonArray("notes") {
                addJsonObject { put("uid", "paper"); put("note", "Remember"); put("updated_at", 4) }
            }
            putJsonArray("bookmarks") {
                for (i in 1..2) addJsonObject { put("paper_key", "paper"); put("q_no", i); put("updated_at", 4) }
            }
        }
        val plan = ArchiveHealth.preview(SyncMerge.empty, onlyNotes)
        assertTrue(plan.changes.all { it.added + it.updated == 0 })
        assertEquals(listOf("笔记", "收藏"), plan.otherChanges.map { it.label })
        assertEquals(listOf(1, 2), plan.otherChanges.map { it.added })
        assertTrue(ArchiveHealth.preview(plan.merged, onlyNotes).otherChanges.isEmpty())
    }

    @Test fun readableTextOnPaperMossAndDarkCardsChipsAndActions() {
        for (theme in listOf("indigo", "paper", "moss")) for (dark in listOf(false, true)) {
            val c = folioColors(theme, dark)
            val pairs = listOf(c.onPrimary to c.primary, c.onSecondaryContainer to c.secondaryContainer,
                c.onBackground to c.background, c.onSurfaceVariant to c.surfaceVariant) +
                listOf(c.surface, c.background, c.surfaceVariant, c.surfaceContainerHigh).flatMap { bg ->
                    listOf(c.primary to bg, c.onSurface to bg, c.onSurfaceVariant to bg)
                }
            for ((fg, bg) in pairs) {
                val a = fg.compositeOver(bg).luminance()
                val b = bg.luminance()
                val ratio = (maxOf(a, b) + .05f) / (minOf(a, b) + .05f)
                assertTrue("$theme dark=$dark $fg / $bg = $ratio", ratio >= 4.5f)
            }
        }
    }
}
