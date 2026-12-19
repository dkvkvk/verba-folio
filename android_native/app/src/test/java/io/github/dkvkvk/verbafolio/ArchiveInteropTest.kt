package io.github.dkvkvk.verbafolio

import io.github.dkvkvk.verbafolio.data.Crypto
import io.github.dkvkvk.verbafolio.domain.ArchiveHealth
import io.github.dkvkvk.verbafolio.domain.SyncMerge
import io.github.dkvkvk.verbafolio.domain.obj
import io.github.dkvkvk.verbafolio.domain.str
import kotlinx.serialization.json.*
import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.File

class ArchiveInteropTest {
    @Test fun roundTripAndCompareBothDirections() {
        // The JVM suite is self-contained. scripts/v42-interop.cjs also supplies
        // fresh archives from both clients, then checks our output in each.
        val dir = System.getenv("VERBA_INTEROP_DIR")?.let(::File)
        val fixture = Crypto.parse(requireNotNull(javaClass.getResourceAsStream("/exam-sync-vector.json")).use { it.readBytes() })
        val input = dir?.let { Crypto.parse(File(it, "clients.json").readBytes()) }
        val secret = (input ?: fixture).str("passphrase")
        val left = input?.obj("left") ?: fixture.obj("payload")
        val right = input?.obj("right") ?: SyncMerge.empty
        val lr = SyncMerge.merge(left, right)
        val rl = SyncMerge.merge(right, left)
        val encrypted = Crypto.encrypt(lr, secret)
        assertEquals(lr, Crypto.decrypt(Crypto.parse(Crypto.bytes(encrypted, Crypto.BACKUP_LIMIT)), secret))
        assertEquals(lr, Crypto.decrypt(Crypto.parse(Crypto.bytes(lr, Crypto.BACKUP_LIMIT)), ""))
        assertEquals(lr, rl)
        if (input == null) return
        val plan = ArchiveHealth.preview(input.obj("legacy"), input.obj("archive"))
        assertEquals(List(7) { 1 }, ArchiveHealth.overview(plan.merged).map { it.second })
        assertEquals(List(7) { 1 }, plan.changes.map { it.added })
        assertEquals(List(7) { 0 }, plan.changes.map { it.updated })
        assertEquals(listOf("掌握状态", "作答记录", "笔记", "收藏"), plan.otherChanges.map { it.label })
        assertEquals(List(4) { 1 }, plan.otherChanges.map { it.added })
        assertEquals(List(4) { 0 }, plan.otherChanges.map { it.updated })
        val output = buildJsonObject {
            put("lr", lr)
            put("rl", rl)
            put("encrypted", encrypted)
            for (client in listOf("web", "qt", "plain", "qtPlain")) {
                val decoded = Crypto.decrypt(input.obj(client), secret)
                // The JS driver compares JSON numbers by value (e.g. reviewed_at 2 and 2.0).
                put(client + "Preview", ArchiveHealth.preview(SyncMerge.empty, decoded).merged)
                put(client, decoded)
            }
        }
        File(dir, "android.json").writeBytes(Crypto.bytes(output, Crypto.BACKUP_LIMIT))
    }
}
