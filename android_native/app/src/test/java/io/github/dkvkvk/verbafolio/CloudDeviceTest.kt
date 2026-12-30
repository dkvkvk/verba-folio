package io.github.dkvkvk.verbafolio

import android.content.Context
import androidx.work.ListenableWorker.Result as WorkResult
import androidx.work.NetworkType
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.testing.WorkManagerTestInitHelper
import io.github.dkvkvk.verbafolio.data.*
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.util.concurrent.TimeUnit

@RunWith(RobolectricTestRunner::class)
@Config(application = TestApp::class, sdk = [34])
class CloudDeviceTest {
    private val context: Context get() = RuntimeEnvironment.getApplication()
    private val grant = buildJsonObject {
        put("device", "a".repeat(32)); put("archive", "b".repeat(32))
        put("access", "c".repeat(43)); put("refresh", "d".repeat(43)); put("expires_in", 900)
    }
    private val device = CloudDevice(VerbaApi("https://test.invalid", grant)).apply {
        stay = true; remember = true; automatic = true; background = true
        secret = "synthetic"; digest = "confirmed"
    }
    private class MemoryVault : CloudVault {
        override var locked = false
        var doc: JsonObject? = null
        override fun exists() = doc != null
        override fun read(): JsonObject? { check(!locked); return doc }
        override fun write(data: JsonObject) { check(!locked); doc = data }
        override fun forget() { doc = null }
    }
    private val vault = MemoryVault()
    @After fun close() { WorkManagerTestInitHelper.closeWorkDatabase() }

    @Test fun keepLoginAloneNeverSavesPassphraseOrEnablesBackground() {
        device.stay = false
        device.persist(vault)
        assertNull(vault.doc)
        assertFalse(device.canResumeInBackground)
        device.stay = true
        device.remember = false
        device.persist(vault)
        assertFalse(checkNotNull(vault.doc).containsKey("secret"))
        val restored = checkNotNull(CloudDevice.restore(vault))
        assertTrue(restored.sameLogin(device))
        assertFalse(restored.unlocked || restored.background || restored.canAutoSync)
        assertFalse(restored.sameLogin(CloudDevice(VerbaApi("https://other.invalid", grant))))
        assertEquals(device.secret, device.refreshed(restored).secret)
    }

    @Test fun managedFirstSyncRestoresWithoutDigestAndHonorsExplicitOptOut() {
        val api = VerbaApi("https://test.invalid", JsonObject(grant + ("sync_mode" to JsonPrimitive("account"))))
        val managed = CloudDevice(api).apply { stay = true }
        managed.persist(vault)
        val restored = checkNotNull(CloudDevice.restore(vault))
        assertTrue(restored.canCheck && restored.canAutoSync)
        assertFalse(restored.canResumeInBackground)
        restored.automatic = false
        restored.persist(vault)
        assertFalse(checkNotNull(CloudDevice.restore(vault)).canCheck)
        restored.claimLocal(context)
        assertTrue(restored.ownsLocal(context))
        assertFalse(CloudDevice(VerbaApi("https://other.invalid", grant)).ownsLocal(context))
    }

    @Test fun onlyConfirmedOptInQueuesOneConnectedRequest() {
        val manager = WorkManager.getInstance(context)
        fun tasks() = manager.getWorkInfosForUniqueWork(device.workName).get(5, TimeUnit.SECONDS)
        device.digest = ""
        device.schedule(context)
        device.digest = "confirmed"
        device.automatic = false
        device.schedule(context)
        device.automatic = true
        device.needsPreview = true
        device.schedule(context)
        assertTrue(tasks().isEmpty())
        device.needsPreview = false
        device.schedule(context)
        val work = tasks().single()
        assertEquals(WorkInfo.State.ENQUEUED, work.state)
        assertEquals(NetworkType.CONNECTED, work.constraints.requiredNetworkType)
        device.schedule(context)
        assertEquals(work.id, tasks().single().id)
        manager.cancelUniqueWork(device.workName)
    }

    @Test fun lockAndRateLimitWaitWhileStaleWorkStopsBeforeNetwork() = runBlocking {
        suspend fun runWork(id: String = device.api.device, archive: String = device.api.archive) =
            resumeCloudWork(context, vault, id, archive)
        device.defer(CloudFailure(429, 3600))
        device.persist(vault)
        vault.locked = true
        repeat(8) { assertEquals(WorkResult.retry(), runWork()) }
        vault.locked = false
        assertEquals(WorkResult.success(), runWork(id = "another-device"))
        assertEquals(WorkResult.success(), runWork(archive = "another-archive"))
        repeat(8) { assertEquals(WorkResult.retry(), runWork()) }
        device.needsPreview = true
        device.persist(vault)
        assertEquals(WorkResult.success(), runWork())
        vault.forget()
        assertEquals(WorkResult.success(), runWork())
    }

    @Test fun retryBudgetSurvivesRestartAndRejectsRevocation() {
        assertThrows(IllegalArgumentException::class.java) { device.defer(CloudFailure(401)) }
        assertThrows(IllegalArgumentException::class.java) { device.defer(CloudFailure(412)) }
        device.defer(CloudFailure(429, 90), 1000L)
        assertEquals(91_000L, device.retryAt)
        device.persist(vault)
        repeat(5) {
            val restored = checkNotNull(CloudDevice.restore(vault))
            assertTrue(restored.canResumeInBackground)
            restored.defer(CloudFailure(503), 1000L)
            assertEquals(31_000L, restored.retryAt)
            restored.persist(vault)
        }
        assertFalse(checkNotNull(CloudDevice.restore(vault)).canResumeInBackground)
    }
}
