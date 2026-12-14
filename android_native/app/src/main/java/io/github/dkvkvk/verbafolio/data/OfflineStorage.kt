package io.github.dkvkvk.verbafolio.data

import android.content.Context
import android.os.StatFs
import android.os.storage.StorageManager
import java.io.File
import java.nio.file.Files

/** Disk pressure is not a network error. Never reclaim another app's cache to make a download fit. */
internal class OfflineSpaceException(message: String) : IllegalStateException(message)

internal class OfflinePublishException(cause: java.io.IOException) :
    IllegalStateException("素材已校验，但未能保存到本机。请稍后重试。", cause)

internal object OfflineStorage {
    private const val MiB = 1024L * 1024

    // Unknown statistics must not masquerade as a full disk. Writes still handle ENOSPC/EDQUOT.
    fun availableBytes(directory: File): Long? = runCatching {
        val stats = StatFs(directory.path)
        stats.availableBytes.takeIf { stats.totalBytes > 0 && it in 0..stats.totalBytes }
    }.getOrNull() ?: runCatching {
        Files.getFileStore(directory.toPath()).usableSpace.takeIf { it >= 0 }
    }.getOrNull()

    fun requireSpace(context: Context, directory: File, bytes: Long) {
        if (bytes <= 0) return
        val available = availableBytes(directory) ?: return
        if (available >= bytes) return
        // This potentially expensive query is only made on the low-space path, on an IO worker.
        val reclaimable = runCatching {
            val storage = context.getSystemService(StorageManager::class.java)
            storage.getAllocatableBytes(storage.getUuidForPath(directory)) >= bytes
        }.getOrDefault(false)
        val missing = 1 + (bytes - available - 1) / MiB
        val action = if (reclaimable) "可先清理系统缓存再重试。" else "请清理后重试。"
        throw OfflineSpaceException("存储空间不足，还需约 $missing MiB。$action")
    }

    fun isFull(error: Throwable): Boolean = generateSequence(error) { it.cause }.take(8).any {
        it is OfflineSpaceException || it.message?.let { text ->
            "ENOSPC" in text || "EDQUOT" in text || text.contains("no space left on device", ignoreCase = true)
        } == true
    }
}
