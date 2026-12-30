package io.github.dkvkvk.verbafolio.data

import android.app.KeyguardManager
import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import androidx.core.content.edit
import androidx.work.*
import androidx.work.ListenableWorker.Result as WorkResult
import io.github.dkvkvk.verbafolio.domain.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.*
import java.io.File
import java.io.IOException
import java.security.KeyStore
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** The device file is opt-in, kept outside backups and bound to a non-exportable Android Keystore key. */
internal class CloudDevice(val api: VerbaApi) {
    var secret = ""
    var digest = ""
    var stay = false
    var remember = false
    var automatic = api.managed
    var background = false
    var offline = false
    var retryAt = 0L
    var needsPreview = false
    private var failedTransfers = 0
    val workName get() = "verba-sync-" + api.archive
    val unlocked get() = api.grant != null && (api.managed || secret.isNotBlank() && digest.isNotBlank())
    val canAutoSync get() = automatic && unlocked && !needsPreview
    val canCheck get() = api.resolvingMode || canAutoSync

    fun resolveMode() {
        if (!api.resolvingMode) return
        api.refreshIfNeeded()
        if (api.mode.isNotEmpty()) needsPreview = false
        if (api.managed) {
            secret = ""
            remember = false
            if (digest.isBlank()) automatic = true
        }
    }
    val canResumeInBackground get() = stay && (api.managed || remember) && background && canAutoSync

    // The Room database survives logout. Never copy one user's records into
    // another account just because that account signed in on the same device.
    fun ownsLocal(context: Context): Boolean {
        val owner = context.getSharedPreferences("folio", Context.MODE_PRIVATE).getString("cloud-local-owner", null)
        return owner == null || owner == api.profileId
    }

    fun claimLocal(context: Context) {
        val prefs = context.getSharedPreferences("folio", Context.MODE_PRIVATE)
        val id = api.profileId
        if (prefs.getString("cloud-local-owner", null) != id) prefs.edit { putString("cloud-local-owner", id) }
    }

    fun sameLogin(other: CloudDevice) = api.base == other.api.base && api.archive == other.api.archive &&
        api.device == other.api.device && api.grant != null

    fun refreshed(saved: CloudDevice): CloudDevice {
        require(sameLogin(saved))
        if (!saved.remember && !remember) saved.secret = secret
        // Keep the in-memory encrypted retry and idempotency key if the grant hasn't rotated.
        if (api.grant != saved.api.grant) return saved
        secret = saved.secret
        digest = saved.digest
        remember = saved.remember
        automatic = saved.automatic
        background = saved.background
        needsPreview = saved.needsPreview
        offline = saved.offline
        retryAt = saved.retryAt
        failedTransfers = saved.failedTransfers
        return this
    }

    fun defer(failure: CloudFailure, now: Long = System.currentTimeMillis()) {
        require(failure.temporary)
        offline = failure.status == 0
        if (++failedTransfers > 5 && api.mode.isEmpty() && digest.isNotEmpty()) needsPreview = true
        retryAt = now + failure.retry.coerceIn(30, 3600) * 1000L
    }

    fun record(context: Context, result: CloudResult) {
        digest = result.digest
        offline = false
        retryAt = 0
        failedTransfers = 0
        needsPreview = false
        context.getSharedPreferences("folio", Context.MODE_PRIVATE).edit { putLong("last-sync-at", System.currentTimeMillis()) }
    }

    fun persist(vault: CloudVault) {
        if (!stay) return
        vault.write(buildJsonObject {
            put("base", api.base); put("grant", checkNotNull(api.grant))
            if (remember) put("secret", secret)
            put("remember", remember)
            put("digest", digest); put("automatic", automatic); put("background", background)
            put("autoPolicy", 1)
            put("offline", offline)
            put("retryAt", retryAt)
            put("failedTransfers", failedTransfers)
            put("needsPreview", needsPreview)
        })
    }

    fun schedule(context: Context, now: Boolean = false) {
        if (!canResumeInBackground) return
        val connected = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
        val request = OneTimeWorkRequestBuilder<CloudWorker>()
            .setConstraints(connected)
            .setInputData(workDataOf("device" to api.device, "archive" to api.archive))
            .setInitialDelay(maxOf(if (now) 0L else 8000L, retryAt - System.currentTimeMillis()), TimeUnit.MILLISECONDS)
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS).build()
        WorkManager.getInstance(context).enqueueUniqueWork(workName, ExistingWorkPolicy.KEEP, request)
    }

    companion object {
        val mutex = Mutex()
        val backgroundChanges = MutableStateFlow(0L)
        fun restore(vault: CloudVault): CloudDevice? {
            val doc = vault.read() ?: return null
            return CloudDevice(VerbaApi(doc.str("base"), doc.obj("grant"))).apply {
                stay = true
                remember = !api.managed && doc.str("remember") == "true"
                if (remember) secret = doc.str("secret")
                digest = doc.str("digest")
                automatic = if (api.managed && digest.isBlank() && doc.str("autoPolicy").isEmpty()) true
                    else (api.managed || digest.isNotBlank()) && doc.str("automatic") == "true"
                background = (api.managed || remember) && automatic && doc.str("background") == "true"
                offline = doc.str("offline") == "true"
                retryAt = doc.str("retryAt").toLongOrNull() ?: 0
                failedTransfers = doc.str("failedTransfers").toIntOrNull()?.coerceIn(0, 6) ?: 0
                needsPreview = !api.managed && doc.str("needsPreview") == "true"
            }
        }
    }
}

internal interface CloudVault {
    val locked: Boolean
    fun exists(): Boolean
    fun read(): JsonObject?
    fun write(data: JsonObject)
    fun forget()
}

internal class DeviceVault(private val context: Context, private val alias: String = "verba-folio-device") : CloudVault {
    private val file = AtomicFile(File(context.noBackupFilesDir, "$alias.bin"))
    private val keyStore get() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    override val locked get() = context.getSystemService(KeyguardManager::class.java)?.isDeviceLocked == true
    override fun exists() = file.baseFile.exists()

    private fun key(create: Boolean): SecretKey {
        val stored = keyStore.getKey(alias, null) as? SecretKey
        if (stored != null) return stored
        check(create) { "请解锁本机并重新登录。" }
        val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256).build()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
            .apply { init(spec) }.generateKey()
    }

    override fun read(): JsonObject? {
        if (!exists()) return null
        check(!locked) { "请先解锁设备。" }
        val encrypted = file.readFully()
        require(encrypted.size in 29..65536)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(false), GCMParameterSpec(128, encrypted, 0, 12))
        return Crypto.parse(cipher.doFinal(encrypted, 12, encrypted.size - 12), 65536)
    }

    override fun write(data: JsonObject) {
        check(!locked) { "请先解锁设备。" }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key(true))
        val encrypted = cipher.iv + cipher.doFinal(Crypto.bytes(data, 65500))
        val output = file.startWrite()
        try {
            output.write(encrypted)
            file.finishWrite(output)
        } catch (failure: IOException) {
            file.failWrite(output)
            throw failure
        }
    }

    override fun forget() {
        val present = exists()
        file.delete()
        if (present) keyStore.deleteEntry(alias)
    }
}

/** Does no work without explicit opt-in. WorkManager never gets a token, account password or passphrase. */
class CloudWorker(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        resumeCloudWork(applicationContext, DeviceVault(applicationContext),
            inputData.getString("device"), inputData.getString("archive")) { isStopped }
    }
}

/** Re-check the saved login and all opt-ins *after* waiting for the foreground session. */
internal suspend fun resumeCloudWork(
    context: Context, vault: CloudVault, targetDevice: String?, targetArchive: String?, stopped: () -> Boolean = { false },
): WorkResult = CloudDevice.mutex.withLock {
    if (!vault.exists() || stopped()) return@withLock WorkResult.success()
    if (vault.locked) return@withLock WorkResult.retry()
    try {
        val device = CloudDevice.restore(vault) ?: return@withLock WorkResult.success()
        if (!device.canResumeInBackground || device.api.device != targetDevice || device.api.archive != targetArchive ||
            !device.ownsLocal(context))
            return@withLock WorkResult.success()
        // Waiting for unlock or Retry-After must not exhaust the queue's retry budget.
        if (device.retryAt > System.currentTimeMillis()) return@withLock WorkResult.retry()
        val job = currentCoroutineContext().job
        device.api.active = { job.isActive && !stopped() && !vault.locked && vault.exists() }
        device.api.rotated = { device.persist(vault) }
        try {
            LearningStore(context).use { store ->
                device.claimLocal(context)
                val done = checkNotNull(synchronize(device.api, RoomArchive(store), device.secret, automatic = true))
                device.record(context, done)
                device.persist(vault)
                VerbaStatusWidgetProvider.refresh(context, store.snapshot())
                if (done.clean) WorkResult.success() else WorkResult.retry()
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (failure: Exception) {
            if (vault.locked) return@withLock WorkResult.retry()
            if (!device.api.active()) return@withLock WorkResult.success()
            when {
                failure is CloudFailure && failure.temporary -> {
                    device.defer(failure)
                    device.persist(vault)
                    if (device.needsPreview) WorkResult.failure() else WorkResult.retry()
                }
                failure is CloudFailure && failure.revoked -> {
                    vault.forget()
                    WorkResult.failure()
                }
                else -> {
                    device.needsPreview = true
                    device.persist(vault)
                    WorkResult.failure()
                }
            }
        } finally {
            CloudDevice.backgroundChanges.update { it + 1 }
        }
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        if (vault.locked) WorkResult.retry() else WorkResult.failure()
    }
}
