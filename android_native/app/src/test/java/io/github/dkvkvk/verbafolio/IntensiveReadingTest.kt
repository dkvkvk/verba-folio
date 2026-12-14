package io.github.dkvkvk.verbafolio

import io.github.dkvkvk.verbafolio.data.*
import io.github.dkvkvk.verbafolio.domain.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.nio.file.Files

class IntensiveReadingTest {
    @Test fun realAssetHasWordBoundariesNoOverlapsAndNoMarkupInterpretation() {
        val index = Collocations.parse(File("../../web/collocations.json").readText())
        assertTrue(index.entries.size >= 400)
        val text = "readdress address2 _address 3address ADDRESS! Account  FOR it. Attribute the rise to work."
        val hits = index.matches(text)
        assertEquals(listOf("ADDRESS", "Account  FOR", "Attribute the rise to", "work"), hits.map { text.substring(it.range) })
        assertEquals("Account  FOR it.", hits[1].sentence(text))
        assertFalse(index.matches("attribute to").any { it.entry.expr == "attribute ... to" })
        assertFalse(index.matches("attribute the first. Sentence to").any { it.entry.expr == "attribute ... to" })
        assertTrue(index.matches("address-book address's account\nfor").none { it.entry.expr == "address" || it.entry.expr == "account for" })
        val literal = "<img onerror='x'> novel."
        assertEquals("novel", literal.substring(index.matches(literal).single().range))
        assertTrue(index.matches("be subject to").single().entry.expr == "be subject to")
        assertTrue(index.matches("co-address", "cet4").isEmpty())
        assertFalse(index.matches("attribute one two three four five six to", "cet4").any { it.entry.key == "attribute-to" })
        assertTrue(index.matches("attribute one two three four five to", "cet4").any { it.entry.key == "attribute-to" })
        assertTrue(index.matches("Address", "other").isEmpty())
        val long = "novel ".repeat(6000)
        assertEquals(6000, index.matches(long).size)
    }

    @Test fun articleWireStorageDoesNotInventQuestionsOrOverwriteFiles() {
        val body = "  New-generation tests don't stop.\r\n\r\n  A fresh start.  "
        val reading = Reading.create(" Notes ", body, "cet6", "译文", "时事")
        assertEquals(7, reading.words)
        assertEquals("New-generation tests don't stop.\n\nA fresh start.", reading.body)
        assertTrue(reading.summary.contains("约 1 分钟"))
        assertTrue(Reading.create("T", "study ".repeat(181), "cet6").summary.contains("约 2 分钟"))
        assertTrue(reading.paper().parts.single().items.isEmpty())
        assertEquals(reading, Reading.parse(Crypto.parse(Crypto.bytes(reading.wire(), ReadingLibrary.LIMIT))))
        val folder = Files.createTempDirectory("verba-personal-test").toFile()
        try {
            val library = ReadingLibrary(folder)
            library.save(reading)
            library.save(reading)
            assertEquals(listOf(reading), ReadingLibrary(folder).list())
            val conflict = Reading.create("T", "other", "cet6", id = reading.id)
            assertThrows(IllegalStateException::class.java) { library.save(conflict) }
            assertEquals(reading, library.load(reading.key))
        } finally {
            File(folder, reading.key + ".json").delete()
            folder.delete()
        }
        assertThrows(IllegalArgumentException::class.java) { Reading.create("T", "无英文", "cet6") }
        assertThrows(IllegalArgumentException::class.java) { Reading.create("T", "a".repeat(40001), "cet4") }
        assertThrows(IllegalArgumentException::class.java) { Reading.create("T", "test", "cet4", id = "../path") }
        assertThrows(IllegalArgumentException::class.java) {
            Reading.parse(JsonObject(reading.wire() + ("questions" to JsonArray(listOf(JsonPrimitive(7))))))
        }
    }

    @Test fun sharedVectorMergesBothWaysAndDecrypts() {
        fun fixture(suffix: String) = Crypto.parse(File("../../scripts/fixtures/v41-mistake-tags$suffix.json").readBytes())
        val vector = fixture("")
        val legacy = vector.obj("legacy")
        fun record(which: String) = JsonObject(legacy + ("web_records" to
            JsonObject(legacy.obj("web_records") + ("mistakeTags" to vector.obj(which)))))
        val remote = Crypto.decrypt(fixture("-encrypted"), vector.str("passphrase"))
        assertEquals(record("remote"), remote)
        val local = record("local")
        val merged = SyncMerge.merge(local, remote)
        assertEquals(merged, SyncMerge.merge(remote, local))
        assertEquals(merged, SyncMerge.merge(merged, legacy))
        assertEquals(merged, SyncMerge.merge(merged, merged))
        val result = merged.obj("web_records").obj("mistakeTags")
        for ((uid, side) in vector.obj("winners")) {
            assertEquals(MistakeTags.read(vector.obj(side.jsonPrimitive.content), uid), MistakeTags.read(result, uid))
        }
        assertNull(SyncMerge.merge(legacy, legacy).obj("web_records")["mistakeTags"])
        assertEquals(merged, Crypto.decrypt(Crypto.encrypt(merged, "pass"), "pass"))
        listOf("""{"uid":"a","updated_at":"123","tags":["location"]}""",
            """{"uid":"a","updated_at":123,"tags":["location"],"deleted":"true"}""",
            """{"uid":"a","updated_at":123,"tags":["location"],"note":"\u0000"}""",
            """{"uid":"b","updated_at":123,"tags":["location"]}""").forEach { malformed ->
            val invalid = JsonObject(legacy + ("web_records" to buildJsonObject {
                putJsonObject("mistakeTags") { put("a", Json.parseToJsonElement(malformed)) }
            }))
            assertThrows(IllegalArgumentException::class.java) { SyncMerge.merge(local, invalid) }
        }
    }

    @Test fun distributionDrillAndRecapFilterDeletedAndUntagged() {
        val key = "cet6-2025"
        val questions = (1..4).map { Question("$key:reading1:$it", it, "reading1", "", "mcq", "prompt", "B",
            "explanation", listOf(Option("A", "a"), Option("B", "b"))) }
        val paper = Paper(PaperHeader(1, key, "cet6", "name", null, 4),
            listOf(Part("reading1", "reading1", "阅读", questions)), "")
        val records = buildJsonObject {
            putJsonArray("attempts") {
                questions.forEach { q -> addJsonObject {
                    put("uid", q.uid); put("paper_key", key); put("chosen", "A"); put("answer", "B")
                } }
            }
            putJsonObject("mistakeTags") {
                val tags = listOf(listOf("syntax", "location", "location", "distractor"),
                    listOf("syntax", "careless"), emptyList())
                tags.forEachIndexed { i, ids ->
                    val uid = questions[i].uid
                    put(uid, MistakeTags.make(uid, ids, "", 100).wire())
                }
            }
        }
        val archive = JsonObject(SyncMerge.empty + ("web_records" to records))
        val stats = MistakeTags.counts(archive)
        assertEquals(listOf("syntax", "location", "distractor", "careless"), stats.map { it.cause.id })
        assertEquals(listOf(100, 50, 50, 50), stats.map { it.percent })
        val selected = selectDrill(archive, "", emptySet(), "高频错题优先", 20, { "cet6" }, "distractor") { paper }
        assertEquals(1, selected.single().question.number)
        val report = weeklyMarkdown(activityDays(archive), stats)
        assertTrue("长难句误解" in report && "审题粗心" !in report)
        fun output(solutions: Boolean) = bookletMarkdown(booklet(archive, emptyList(), "cet6", 0,
            setOf("wrong"), solutions, emptyMap()) { paper })
        assertTrue("错因防坑" !in output(false))
        assertTrue("错因防坑" in output(true) && "审题粗心" !in output(true))
    }
}
