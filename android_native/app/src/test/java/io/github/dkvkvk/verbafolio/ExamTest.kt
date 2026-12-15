package io.github.dkvkvk.verbafolio

import io.github.dkvkvk.verbafolio.data.*
import io.github.dkvkvk.verbafolio.domain.*
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import android.graphics.Bitmap
import android.graphics.Canvas

internal fun fullPaper(exam: String): Paper {
    val header = PaperHeader(1,"2026-kaoyan-1",exam,"测试卷","audio")
    val counts = if (exam=="kaoyan") listOf("cloze" to 20,"reading1" to 20,"matching" to 5)
        else listOf("listening" to 25,"cloze" to 10,"matching" to 10,"reading1" to 5,"reading2" to 5)
    val parts = (listOf("writing" to 1)+counts+("translation" to 1)).map { (type,n) ->
        val task = type=="writing" || type=="translation"
        Part(type,type,type,(1..n).map { number ->
            Question("$type:$number",number,type,type,type,"prompt-$type",if (task) null else "A","review-only",
                if (task) emptyList() else listOf(Option("A","option-one"),Option("B","option-two")))
        })
    }
    return Paper(header,parts,"secret-transcript")
}

class ExamTest {
    @Test fun frequencyContextLocatesQuestionOrPassage() {
        val p = fullPaper("cet4")
        val paper = p.copy(parts = p.parts.map {
            if (it.type == "reading2") it.copy(passages = listOf(Passage("A line\n from the original.", 0))) else it
        })
        assertEquals("reading2:1", paper.sourceUid("…line from the…"))
        assertEquals("listening:1", paper.sourceUid("secret-transcript"))
        assertEquals("translation:1", paper.sourceUid("prompt-translation"))
        assertEquals("", paper.sourceUid("not in this paper"))
        assertEquals("", paper.sourceUid(""))
    }

    @Test fun deadlinesAndOnceOnlyAudio() {
        for (exam in listOf("cet4","cet6")) {
            val start = ExamCheckpoint("test",exam,0)
            assertTrue(start.allows("writing"))
            assertFalse(start.allows("reading1"))
            assertNull(start.consume(0))
            val listening = start.advance(10000,true)
            assertFalse(listening.allows("writing"))
            assertTrue(listening.allows("listening"))
            val played = checkNotNull(listening.consume(11000))
            val resumed = Json.decodeFromString<ExamCheckpoint>(Json.encodeToString(played))
            assertNull(resumed.consume(12000))
            val final = resumed.advance(1900000)
            assertTrue(final.allows("translation"))
            assertTrue(final.allows("reading2"))
            assertFalse(final.allows("listening"))
            assertEquals(listOf(10,if (exam=="cet4") 1500 else 1800,4200),final.advance(9000000).used)
        }
        assertEquals(10800000L,ExamCheckpoint("p","kaoyan",0).remaining(0))
    }

    @Test fun weightsAndPendingAssessment() {
        for (exam in listOf("cet4","cet6","kaoyan")) {
            val p = fullPaper(exam)
            assertTrue(p.examReady())
            val choices = p.parts.flatMap {it.items}.associate { it.uid to "A" }
            val row = ExamCheckpoint(p.header.key,exam,answers=choices).result(p,10.0)
            assertNull(estimatedTotal(row))
            assertEquals(if (exam=="kaoyan") 60.0 else 497.0,row.num("objective"),0.001)
            val all = JsonArray(List(5){JsonPrimitive(3)})
            val scored = JsonObject(row + mapOf("writing" to all,"translation" to all))
            assertEquals(if (exam=="kaoyan") 100.0 else 710.0,checkNotNull(estimatedTotal(scored)),0.001)
        }
        val cet = fullPaper("cet4")
        val pending = ExamCheckpoint("p", "cet4", answers = mapOf("listening:1" to "A", "cloze:1" to "A")).result(cet, 5.0)
        assertEquals(listOf(SectionScore("听力",7.1,248.5), SectionScore("阅读",3.55,248.5),
            SectionScore("写作",null,106.5), SectionScore("翻译",null,106.5)), breakdown(cet, pending))
        val englishTwo = buildJsonObject {
            put("exam","kaoyan"); put("paper_key","2024-kaoyan-2"); put("objective",60)
            put("writing",JsonArray(List(5) { JsonPrimitive(3) }))
            put("translation",JsonArray(List(5) { JsonPrimitive(0) }))
        }
        assertEquals(85.0,checkNotNull(estimatedTotal(englishTwo)),.001)
        assertEquals(17.75,objective(fullPaper("cet6"),mapOf("listening:16" to "A","cloze:1" to "A")),0.001)
        assertEquals(2.5,objective(fullPaper("kaoyan"),mapOf("matching:2" to "A","cloze:1" to "A")),0.001)
    }

    @Test fun oldAndNewArchivesConverge() {
        val row = ExamCheckpoint("p","cet4").result(fullPaper("cet4"),5.0)
        fun archive(item: JsonObject) = JsonObject(SyncMerge.empty + ("web_records" to buildJsonObject {
            put("examSims",JsonArray(listOf(item)))
        }))
        val a = archive(row)
        val b = archive(JsonObject(row+("total" to JsonPrimitive(68))))
        val merged = SyncMerge.merge(a,b)
        assertEquals(merged,SyncMerge.merge(b,a))
        assertEquals("68",merged.obj("web_records").rows("examSims").single().str("total"))
        assertEquals(merged,SyncMerge.merge(merged,SyncMerge.empty))
        assertEquals(merged,Crypto.decrypt(Crypto.encrypt(merged,"exam-test"),"exam-test"))
        // A source that encodes zero as 0.0 must not win a tie just for using decimals.
        val intScore = JsonObject(row + mapOf("objective" to JsonPrimitive(0), "resumed" to JsonPrimitive(true)))
        val decimalScore = JsonObject(row + mapOf("objective" to JsonPrimitive(0.0), "resumed" to JsonPrimitive(false)))
        val tie = SyncMerge.merge(archive(decimalScore), archive(intScore))
        assertEquals(intScore,tie.obj("web_records").rows("examSims").single())
    }

    @Test fun sharedWebEnvelopeAndConcurrentRegrade() {
        val vector = Crypto.parse(javaClass.getResourceAsStream("/exam-sync-vector.json")!!.use { it.readBytes() })
        val payload = Crypto.decrypt(vector.obj("envelope"), vector.str("passphrase"))
        assertEquals(vector.obj("payload"), payload)
        val row = payload.obj("web_records").rows("examSims").single()
        assertEquals(JsonPrimitive(true), row["resumed"])
        assertEquals(row.num("total"), checkNotNull(estimatedTotal(row)), 0.001)
        fun archive(item: JsonObject) = JsonObject(SyncMerge.empty + ("web_records" to buildJsonObject {
            put("examSims", JsonArray(listOf(item)))
        }))
        val other = archive(buildJsonObject {
            row.forEach(::put)
            put("writing", Json.parseToJsonElement("[2,3,3,2,3]"))
            put("translation", Json.parseToJsonElement("[3,2,2,3,2]"))
            putJsonObject("drafts") { put("cet4-2025-12-1:writing:1", "A") }
        })
        for ((left, right) in listOf(payload to other, other to payload)) {
            val merged = SyncMerge.merge(left, right)
            assertEquals(row, merged.obj("web_records").rows("examSims").single())
            assertEquals(JsonPrimitive("高频未掌握"), merged.obj("snapshot").rows("vocabulary").single().items("tags").single())
            assertEquals(merged, SyncMerge.merge(merged, SyncMerge.empty))
        }
        assertFalse(SyncMerge.merge(SyncMerge.empty, SyncMerge.empty).obj("web_records").containsKey("examSims"))
        for ((key, value) in mapOf("answers" to "[]", "total" to "null", "writing" to "[4,3,3,3,3]",
            "drafts" to """{"q":2}""", "used" to """["30"]""", "resumed" to "\"true\"")) {
            val malformed = archive(JsonObject(row + (key to Json.parseToJsonElement(value))))
            assertThrows(IllegalArgumentException::class.java) { SyncMerge.validate(malformed) }
        }
    }

    @Test fun manualMasteryPrintAndPersonalNote() {
        val study = Vocabulary.mark(JsonObject(emptyMap()),"work",true,1)
        val terms = listOf("work","study").map {
            ExamTerm(it,"释义","us","uk",mapOf("2025-06" to 2),2,"cet4-demo","2025-06","example")
        }
        assertEquals("study", frequency(terms, emptyList(),0,1,true,study=study).single().term)
        val payload = buildJsonObject {
            putJsonObject("snapshot") {
                put("vocab_study",study)
                putJsonObject("study") {
                    putJsonArray("notes") { addJsonObject { put("uid","q1"); put("text","\uFEFF\t=1+1\nx") } }
                }
                putJsonArray("vocabulary") {
                    addJsonObject {
                        put("term","study"); put("meaning","学习"); put("updated_at",2)
                        putJsonArray("contexts") {
                            addJsonObject { put("uid","freq") }
                            addJsonObject { put("uid","q1") }
                        }
                    }
                }
            }
        }
        val cards = booklet(payload,terms,"cet4",0,setOf("words"),true, emptyMap()) { null }
        assertEquals("study",cards.single().cards.single().title)
        assertTrue(booklet(payload,terms,"cet4",7,setOf("words"),true,emptyMap(), 3 + 7 * 86400L) { null }.isEmpty())
        assertTrue(ankiTsv(payload, terms, listOf("note")).endsWith("\t'=1+1 x\n"))
    }

    @Test fun practiceEditionIncludesPassageButNeverTranscript() {
        val p = fullPaper("cet4")
        val paper = p.copy(transcript="hidden transcript", parts=p.parts.map {
            if (it.type=="reading1") it.copy(passages=listOf(Passage("reading material",0))) else it
        })
        val archive = buildJsonObject {
            putJsonObject("web_records") {
                putJsonArray("attempts") {
                    for (uid in listOf("reading1:1","reading1:2","listening:1")) addJsonObject {
                        put("uid",uid); put("paper_key","cet4-demo"); put("chosen",""); put("sim_id","abc")
                        put("is_correct",0); put("submitted_at",12)
                    }
                }
            }
        }
        fun content(answers: Boolean) = bookletMarkdown(booklet(archive,emptyList(),"cet4",0,
            setOf("wrong"),answers,emptyMap()) { paper })
        assertEquals(1, Regex("reading material").findAll(content(false)).count())
        assertFalse(content(false).contains("hidden transcript"))
        assertTrue(content(true).contains("hidden transcript"))
    }

    @Test fun frequencyAndEscaping() {
        val list = listOf("work","study").map {
            ExamTerm(it,"释义","us","uk",mapOf("2025-06" to 2,"2021-06" to 4),6,"p","2025-06","example")
        }
        val cards = listOf(buildJsonObject { put("term","WORK"); put("stage",3) })
        val result = frequency(list,cards,3,2,true,2026).single()
        assertEquals("study",result.term)
        assertEquals(2,result.count)
        assertTrue(frequency(list,cards,3,3,false,2026).isEmpty())
        for (c in "=+-@") assertEquals("'"+c+"x y",tsvCell("\t"+c+"x\ny"))
        val archive = JsonObject(SyncMerge.empty+("web_records" to buildJsonObject {
            putJsonArray("highlights") { addJsonObject {
                put("paper_key","cet4-test"); put("text","<img>"); put("note","secret"); put("updated_at",123)
            } }
        }))
        fun render(answers: Boolean) = bookletMarkdown(booklet(archive,list,"cet4",0,
            setOf("highlights"),answers,emptyMap()) { null })
        assertFalse(render(false).contains("secret"))
        assertTrue(render(true).contains("secret"))
        assertFalse(render(true).contains("<img>"))
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ExamExportTest {
    @Test fun concordanceAndNativePageLayout() {
        val app = RuntimeEnvironment.getApplication()
        val assets = Assets(app)
        val source = ExamAssets(assets)
        val entries = source.terms.getValue("cet4")
        assertEquals(1500,entries.size)
        val deck = source.saveDeck("高频词",entries.take(50))
        assertEquals(50,assets.dictionary(deck).size)
        val pages = listOf(ChapterPages("中文排版",List(60) { Leaf("错题 $it",listOf("答题卡 · 例句".repeat(60))) }))
        var completed = 0
        val bitmap = Bitmap.createBitmap(595,842,Bitmap.Config.ARGB_8888)
        drawBooklet(pages, { number ->
            assertEquals(completed + 1, number)
            bitmap.eraseColor(0)
            Canvas(bitmap)
        }, {
            val pixels = IntArray(bitmap.width * bitmap.height)
            bitmap.getPixels(pixels,0,bitmap.width,0,0,bitmap.width,bitmap.height)
            fun hasInk(first: Int,last: Int) = (first*595 until last*595).any { pixels[it] != 0 }
            assertTrue(hasInk(0,65) && hasInk(68,785) && hasInk(800,840))
            completed++
        })
        assertTrue(completed > 1)
        bitmap.recycle()
        val file = exportFile(app,"md") { it.write(bookletMarkdown(pages).encodeToByteArray()) }
        assertTrue(file.length() > 0)
        // Robolectric uses the host filesystem. AndroidX compares canonical children against
        // root + "/" even on Windows. Adapt just that separator, retaining the real canonical
        // parent and actual filename. NativeBookletTest checks read-back on Android.
        fun share(candidate: java.io.File): android.net.Uri {
            val canonical = candidate.canonicalFile
            val androidPath = if (java.io.File.separatorChar == '/') canonical else object : java.io.File(canonical.path) {
                override fun getCanonicalPath() = checkNotNull(canonical.parent) + "/" + canonical.name
            }
            return androidx.core.content.FileProvider.getUriForFile(app, app.packageName + ".fileprovider", androidPath)
        }
        val uri = share(file)
        assertEquals("content", uri.scheme)
        assertEquals(listOf("exam_exports", file.name), uri.pathSegments)
        assertThrows(IllegalArgumentException::class.java) { share(java.io.File(app.cacheDir, file.name)) }
    }
}
