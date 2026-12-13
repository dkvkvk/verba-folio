package io.github.dkvkvk.verbafolio

import io.github.dkvkvk.verbafolio.data.Crypto
import io.github.dkvkvk.verbafolio.domain.*
import java.security.MessageDigest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class PolishLoadTest {
    private val fixture = Crypto.parse(javaClass.getResourceAsStream("/polish-load.json")!!.use { it.readBytes() })

    private fun printValue(value: JsonElement?): String = when (value) {
        null -> ""
        is JsonArray -> value.joinToString(",") { printValue(it) }
        is JsonPrimitive -> if (value.isString) value.content else value.doubleOrNull?.toLong()?.toString() ?: value.content
        else -> error("Unexpected fixture field")
    }

    private fun verify(wire: JsonObject) {
        val lines = fixture.obj("fields").flatMap { (key, spec) ->
            val fields = spec.jsonPrimitive.content.split(' ')
            val rows = wire.obj(if (key == "vocabulary") "snapshot" else "web_records").rows(key)
            rows.map { row -> key + "|" + fields.joinToString("|") { printValue(row[it]) } }
        }
        val bytes = lines.sorted().joinToString("\n").toByteArray()
        val hash = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
        assertEquals(fixture.str("sha256"), hash)
        assertEquals(210, Review.mistakes(wire).size)
        assertEquals(99, VideoGuides.boundKeys(wire.obj("web_records")).size)
    }

    @Test fun convergeAndRestoreLargeBackup() {
        val a = fixture.obj("base")
        val b = fixture.obj("delta")
        val start = System.nanoTime()
        val merged = SyncMerge.merge(a, b)
        println("Large fixture: merge ms = " + (System.nanoTime() - start) / 1_000_000)
        verify(merged)
        verify(SyncMerge.merge(b, a))
        verify(SyncMerge.merge(SyncMerge.merge(merged, b), a))
        verify(SyncMerge.merge(merged, a.obj("snapshot"))) // legacy snapshot without web_records
        val before = System.nanoTime()
        val restored = Crypto.decrypt(Crypto.encrypt(merged, "fixture-only"), "fixture-only")
        println("Large fixture: encrypted round trip ms = " + (System.nanoTime() - before) / 1_000_000)
        verify(restored)
        assertEquals(merged, restored)
    }
}
