package io.github.dkvkvk.verbafolio

import io.github.dkvkvk.verbafolio.data.VerbaApi
import io.github.dkvkvk.verbafolio.data.CloudFailure
import io.github.dkvkvk.verbafolio.data.loginDevices
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class LoginDeviceTest {
    private val owner = "a".repeat(32)
    private fun record(key: String, timestamp: Long) = buildJsonObject {
        put("id", key)
        put("name", "Android 手机")
        put("seen", timestamp)
    }
    private fun load(vararg rows: JsonObject) =
        loginDevices(buildJsonObject { put("devices", JsonArray(rows.toList())) }, owner)

    @Test fun currentIsFirstAndIdenticalNamesAreDistinguishable() {
        val rows = load(record("b".repeat(32), 200), record(owner, 100), record("c".repeat(32), 250))
        assertTrue(rows.first().current)
        assertEquals("Android 手机 · 当前设备", rows.first().caption)
        assertEquals("Android 手机 · cccccc", rows[1].caption)
        assertFalse(rows.last().current)
    }

    @Test fun rejectAmbiguousOrUnsafeTargetsBeforeNetworkAccess() {
        assertFalse(CloudFailure(404).unknownDevice)
        assertTrue(CloudFailure(404, detail = "unknown_device").unknownDevice)
        val mine = record(owner, 100)
        assertThrows(IllegalArgumentException::class.java) { load(mine, mine) }
        assertThrows(IllegalArgumentException::class.java) { load(mine, record("not-an-id", 1)) }
        assertThrows(IllegalArgumentException::class.java) { load(record("b".repeat(32), 50)) }
        val grant = buildJsonObject {
            put("device", owner); put("archive", "b".repeat(32))
            put("access", "c".repeat(43)); put("refresh", "d".repeat(43)); put("expires_in", 900)
        }
        val api = VerbaApi("https://test.invalid", grant)
        assertThrows(IllegalArgumentException::class.java) { api.revoke(owner) }
    }
}
