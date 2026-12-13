package io.github.dkvkvk.verbafolio

import io.github.dkvkvk.verbafolio.data.Crypto
import io.github.dkvkvk.verbafolio.domain.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class VideoGuidesTest {
    private val id = "BV0000000009"
    private val target = VideoTarget("test-paper", "2025年12月 六级 第1套 & A", "reading1", "阅读", "test-paper:reading1:1", "1")
    private val fixture get() = Crypto.parse(javaClass.getResourceAsStream("/video-guides-fixture.json")!!.use { it.readBytes() })
    private fun archive(rows: JsonArray) = JsonObject(SyncMerge.empty + ("web_records" to buildJsonObject {
        put("videoLinks", rows)
        putJsonArray("notes") { addJsonObject { put("uid", "note"); put("note", "笔记") } }
    }))

    @Test fun strictInputAndOfficialUrls() {
        assertEquals(VideoClip(id), VideoGuides.parse(id))
        val clip = VideoGuides.parse("https://m.bilibili.com/video/$id/?p=3&t=1h2m3s&share=tracker#foo")
        assertEquals(VideoClip(id, 3, 3723), clip)
        assertEquals(clip, VideoGuides.parse(clip.url()))
        for (url in listOf("bv0000000009", id + "a", "http://www.bilibili.com/video/$id",
            "javascript:alert(1)", "https://www.bilibili.com.evil.test/video/$id", "https://u@www.bilibili.com/video/$id",
            "https://www.bilibili.com:443/video/$id", "https://www.bilibili.com/x/../video/$id",
            clip.url() + "&t=1", clip.url().replace("3723", "-5"), clip.url().replace("3723", "86401"),
            clip.url().replace("3723", "1.2"), clip.url().replace("p=3", "p=0"), clip.url().replace("p=3", "p=1001"))) {
            assertThrows(IllegalArgumentException::class.java) { VideoGuides.parse(url) }
        }
        assertTrue(assertThrows(IllegalArgumentException::class.java) {
            VideoGuides.parse("https://b23.tv/test")
        }.message!!.contains("完整链接"))
        assertTrue(target.searchUrl().startsWith("https://search.bilibili.com/all?keyword="))
        assertTrue(target.searchUrl().contains("%26"))
    }

    @Test fun scopeAndSourcePriority() {
        val empty = JsonObject(emptyMap())
        assertNull(VideoGuides.resolve(target, emptyList(), empty))
        val index = fixture
        val scopes = target.scopes.map { it.first }
        val personal = scopes.mapIndexed { i, key ->
            VideoGuides.edit(emptyList(), key, VideoClip(id, i + 1), 1.0).single().jsonObject
        }
        for (n in scopes.indices) {
            assertEquals(n + 1, VideoGuides.resolve(target, personal.drop(n), index)!!.clip.p)
            val scope = target.copy(uid = if (n == 0) target.uid else "", section = if (n < 2) "reading1" else "")
            assertEquals("BV000000000" + (3 - n), VideoGuides.resolve(scope, emptyList(), index)!!.clip.bvid)
        }
    }

    @Test fun webVideoEnvelopePreservesNotesAndDeletion() {
        val data = Crypto.parse(javaClass.getResourceAsStream("/video-sync-vector.json")!!.use { it.readBytes() })
        val wire = Crypto.decrypt(data.obj("envelope"), data.str("passphrase"))
        assertEquals(data.obj("payload"), wire)
        val records = SyncMerge.merge(SyncMerge.empty, wire).obj("web_records")
        assertEquals(wire.obj("web_records").rows("videoLinks"), records.rows("videoLinks"))
        assertEquals("保留原笔记", records.rows("notes").single().str("note"))
        assertEquals("true", records.rows("videoLinks").last().str("deleted"))
    }

    @Test fun oldBackupEncryptionAndTombstoneTies() {
        val key = target.scopes.first().first
        val rows = VideoGuides.edit(emptyList(), key, VideoClip(id, 2, 95), 10.0)
        val old = JsonObject(SyncMerge.empty - "web_records")
        val bound = SyncMerge.merge(old, archive(rows))
        assertEquals(rows, bound.obj("web_records")["videoLinks"])
        assertEquals(bound, Crypto.decrypt(Crypto.encrypt(bound, "测试口令"), "测试口令"))
        val deletion = archive(VideoGuides.edit(emptyList(), key, null, 10.0))
        val left = SyncMerge.merge(bound, deletion)
        val right = SyncMerge.merge(deletion, bound)
        assertEquals(left, right)
        val records = left.obj("web_records")
        assertEquals(1, records.rows("notes").size)
        assertEquals("true", records.rows("videoLinks").single().str("deleted"))
        assertEquals(left, SyncMerge.merge(left, bound))
        assertEquals("BV0000000003", VideoGuides.resolve(target, records.rows("videoLinks"), fixture)!!.clip.bvid)
        val low = VideoGuides.edit(emptyList(), key, VideoClip(id, title = "😀"), 11.0)
        val high = VideoGuides.edit(emptyList(), key, VideoClip(id, title = "\uE000"), 11.0)
        assertEquals(high, VideoGuides.merge((low + high).map { it.jsonObject }))
        assertEquals(high, VideoGuides.merge((high + low).map { it.jsonObject }))
    }
}
