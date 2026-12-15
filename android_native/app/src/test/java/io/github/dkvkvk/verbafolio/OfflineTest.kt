package io.github.dkvkvk.verbafolio

import android.content.Context
import androidx.work.testing.TestListenableWorkerBuilder
import androidx.work.ListenableWorker
import androidx.work.workDataOf
import kotlinx.coroutines.runBlocking
import io.github.dkvkvk.verbafolio.data.*
import io.github.dkvkvk.verbafolio.domain.*
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowStatFs
import java.io.File
import java.io.ByteArrayOutputStream
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class OfflineTest {
    private val context: Context get() = RuntimeEnvironment.getApplication()
    private val tooling = File("../.tooling")

    @Test fun catalogIsCompleteWithoutNetworkOrInstalledDatabase() {
        val assets = Assets(context)
        val repo = PaperRepository(context, assets)
        assertEquals(168, repo.catalog.size)
        assertEquals(8341, repo.catalog.sumOf { it.count })
        assertEquals(95, repo.catalog.count { assets.manifest.find(it.audio) != null })
        assertEquals(76, assets.manifest.tracks.size)
        assertEquals(12, assets.books.size)
        assertEquals(57350, assets.books.sumOf { it.length })
        assertTrue(repo.cachedKeys().isEmpty())
    }

    @Test fun previewDistinguishesUnknownSizesFromOfflineInstallAndSkipsDuplicateRows() {
        val audio = Resource("a.m4a", "听力", 5_000, partial = 2_000)
        val done = Resource("done.m4a", "已安装", 7_000, installed = 7_000)
        val ready = Resource("ready.m4a", "待校验", 4_000, partial = 4_000)
        val plan = listOf(audio, done, ready, audio).offlinePlan()
        assertEquals(3_000L, plan.download)
        assertEquals(3_000L, plan.space)
        assertEquals(1L, plan.shortage(2_999L))
        assertEquals(0L, plan.shortage(3_000L))
        assertEquals(0L, plan.shortage(null))
        assertEquals(0L, listOf(ready).offlinePlan().shortage(0))
        assertEquals(0L, plan.shortage(-1L))
        for (bytes in listOf(0L, -1L, Long.MAX_VALUE)) {
            val unknown = Resource("unknown.m4a", "未知", bytes)
            assertNull(unknown.remaining)
            val mixed = listOf(unknown, audio).offlinePlan()
            assertNull(mixed.download)
            assertNull(mixed.space)
            assertEquals(0L, mixed.shortage(3_000))
            assertEquals(1L, mixed.shortage(2_999))
        }
        assertEquals(5_000L, audio.copy(partial = 6_000).remaining)
        assertEquals(5_000L, audio.copy(partial = -1).remaining)
        val book = Resource("book:test", "估算", 9_000)
        assertEquals(9_000L, listOf(book).offlinePlan().space)
        assertEquals(0L, listOf(book).offlinePlan().shortage(1))
    }

    @Test fun bankPreviewCountsStoredFilesButOnlyReusesCompleteOrResumableBytes() {
        val assets = Assets(context)
        val output = assets.bankFile
        val part = File(output.path + ".part")
        val restart = File(output.path + ".restart")
        fun length(file: File, size: Long) = java.io.RandomAccessFile(file, "rw").use { it.setLength(size) }
        val reserve = BankArchive.MIN_SPACE
        val bytes = Assets.BANK_SIZE
        val checkpoint = 1024L
        length(output, 512) // Truncated final names are not used as Range offsets.
        assertEquals(bytes, assets.bankResource().remaining)
        output.delete()
        length(part, checkpoint)
        length(restart, 512)
        val paused = assets.bankResource()
        assertEquals(checkpoint + 512, paused.occupied)
        assertEquals(bytes - checkpoint, paused.remaining)
        assertEquals(bytes - checkpoint + reserve, listOf(paused).offlinePlan().space)
        assertEquals(reserve, listOf(paused).offlinePlan(localBank = true).space)
        length(restart, bytes)
        val complete = assets.bankResource()
        assertEquals(bytes + checkpoint, complete.occupied)
        assertEquals(0L, complete.remaining)
        assertEquals(reserve - checkpoint, listOf(complete).offlinePlan().space)
        assertEquals(0L, listOf(complete).offlinePlan().shortage(reserve - checkpoint))
        assertEquals(reserve, listOf(complete).offlinePlan(localBank = true).space)
        length(part, bytes + 1)
        length(restart, bytes + 1)
        assertEquals(bytes, assets.bankResource().remaining)
    }

    @Test fun lowSpaceAllowsExactRangeButProtectsCheckpointWhenRangeIsIgnored() {
        MockWebServer().use { server ->
            server.start()
            val client = okhttp3.OkHttpClient.Builder().addInterceptor { chain ->
                chain.proceed(chain.request().newBuilder().url(server.url("/data")).build())
            }.build()
            val assets = Assets(context, client)
            val dir = File(context.cacheDir, "limited").apply { mkdirs() }
            val file = File(dir, "test.bin")
            val part = File(file.path + ".part")
            val block = ShadowStatFs.BLOCK_SIZE
            val bytes = ByteArray(2 * block) { (it % 97).toByte() }
            val hash = Assets.sha256(File(dir, "original.bin").also { it.writeBytes(bytes) })
            val prefix = bytes.copyOf(block)
            part.writeBytes(prefix)
            val urls = listOf("https://example.org/file")
            try {
                ShadowStatFs.registerStats(dir, 20, 0, 0)
                assertThrows(OfflineSpaceException::class.java) { assets.download(file, urls, bytes.size.toLong(), hash) {} }
                assertEquals(0, server.requestCount)
                ShadowStatFs.registerStats(dir, 20, 1, 1)
                server.enqueue(MockResponse().setBody(okio.Buffer().write(bytes)))
                assertThrows(OfflineSpaceException::class.java) { assets.download(file, urls, bytes.size.toLong(), hash) {} }
                assertArrayEquals(prefix, part.readBytes())
                assertFalse(File(file.path + ".restart").exists())
                server.enqueue(MockResponse().setResponseCode(206)
                    .addHeader("Content-Range", "bytes $block-${bytes.lastIndex}/${bytes.size}")
                    .setBody(okio.Buffer().write(bytes, block, block)))
                assertArrayEquals(bytes, assets.download(file, urls, bytes.size.toLong(), hash) {}.readBytes())
                repeat(2) { assertEquals("bytes=$block-", server.takeRequest().getHeader("Range")) }
            } finally { ShadowStatFs.unregisterStats(dir) }
        }
    }

    @Test fun rejectTraversalAndDuplicatePaths() {
        for (path in listOf("../escape", "kaoyan-assets/../bad.png", "CET-Practice/_internal/seed/cet6.db")) {
            val bytes = ByteArrayOutputStream()
            ZipOutputStream(bytes).use { zip ->
                for (name in listOf("seed/cet6.db", path)) {
                    zip.putNextEntry(ZipEntry(name))
                    zip.write(1)
                    zip.closeEntry()
                }
            }
            val target = File(context.cacheDir, "stage").apply { mkdirs() }
            assertThrows(Exception::class.java) { BankArchive.unpack(bytes.toByteArray().inputStream(), target) }
            assertFalse(File(context.cacheDir, "escape").exists())
            target.deleteRecursively()
        }
    }

    @Test fun resumeFailoverAndRejectCorruption() {
        MockWebServer().use { server ->
            server.start()
            val http = okhttp3.OkHttpClient.Builder().addInterceptor { chain ->
                chain.proceed(chain.request().newBuilder().url(server.url("/data")).build())
            }.build()
            val assets = Assets(context, http)
            val output = File(context.cacheDir, "test.bin")
            val temp = File(output.path + ".part")
            temp.writeText("abcd")
            val expected = Assets.sha256(temp)
            temp.writeText("ab")
            val urls = listOf("https://one.example/file", "https://two.example/file")
            server.enqueue(MockResponse().setResponseCode(503))
            server.enqueue(MockResponse().setResponseCode(206).addHeader("Content-Range", "bytes 2-3/4").setBody("cd"))
            assertEquals("abcd", assets.download(output, urls, 4, expected) {}.readText())
            assertEquals("bytes=2-", server.takeRequest().getHeader("Range"))
            assertEquals("bytes=2-", server.takeRequest().getHeader("Range"))
            output.delete()
            server.enqueue(MockResponse().setBody("oops"))
            server.enqueue(MockResponse().setHeader("Content-Type","text/html").setBody("abcd"))
            assertThrows(IllegalStateException::class.java) { assets.download(output, urls, 4, expected) {} }
            assertFalse(output.exists())
            temp.writeText("xx")
            server.enqueue(MockResponse().setBody("abcd"))
            assertEquals("abcd", assets.download(output, urls, 4, expected) {}.readText())
        }
    }

    @Test fun interruptedRestartKeepsCheckpoint() {
        MockWebServer().use { server ->
            server.start()
            val http = okhttp3.OkHttpClient.Builder().addInterceptor { chain ->
                chain.proceed(chain.request().newBuilder().url(server.url("/restart")).build())
            }.build()
            val assets = Assets(context, http)
            val target = File(context.cacheDir, "checkpoint.bin")
            val partial = File(target.path + ".part")
            val bytes = ByteArray(200000) { (it % 103).toByte() }
            val checkpoint = bytes.copyOf(90000)
            val expected = Assets.sha256(File(context.cacheDir, "whole.bin").also { it.writeBytes(bytes) })
            val urls = listOf("https://example.org/offline")
            partial.writeBytes(checkpoint)
            server.enqueue(MockResponse().setBody(okio.Buffer().write(bytes))) // Range ignored
            assertThrows(java.util.concurrent.CancellationException::class.java) {
                assets.download(target, urls, bytes.size.toLong(), expected) {
                    throw java.util.concurrent.CancellationException()
                }
            }
            assertArrayEquals(checkpoint, partial.readBytes())
            assertFalse(target.exists())
            server.enqueue(MockResponse().setBody(okio.Buffer().write(ByteArray(bytes.size))))
            assertThrows(IllegalStateException::class.java) {
                assets.download(target, urls, bytes.size.toLong(), expected) {}
            }
            assertArrayEquals(checkpoint, partial.readBytes())
            assertFalse(File(target.path + ".restart").exists())
            server.enqueue(MockResponse().setResponseCode(206)
                .addHeader("Content-Range", "bytes 90000-199999/200000")
                .setBody(okio.Buffer().write(bytes, 90000, 110000)))
            assets.download(target, urls, bytes.size.toLong(), expected) {}
            repeat(3) { assertEquals("bytes=90000-", server.takeRequest().getHeader("Range")) }
            assertArrayEquals(bytes, target.readBytes())
            assertFalse(partial.exists())
        }
    }

    // Fresh worker per invocation, no real transport even when the offline-only invariant regresses.
    private class LocalTask(private val app: Context) {
        var attempts = 0
            private set
        private val client = okhttp3.OkHttpClient.Builder().addInterceptor {
            attempts++
            throw java.io.IOException("Unexpected network request in a local installation")
        }.build()

        fun run(id: String) = runBlocking {
            TestListenableWorkerBuilder<AssetWorker>(app)
                .setTags(listOf("local"))
                .setInputData(workDataOf("asset" to id, "title" to "离线验收"))
                .setWorkerFactory(object : androidx.work.WorkerFactory() {
                    override fun createWorker(appContext: Context, workerClassName: String, workerParameters: androidx.work.WorkerParameters) =
                        AssetWorker(appContext, workerParameters, Assets(appContext, client))
                }).build().doWork()
        }
    }

    @Test fun localInstallRejectsCorruptRestartWithoutBypassingWifi() {
        val assets = Assets(context)
        val track = assets.manifest.tracks.values.first()
        val target = assets.audioFile(track)
        val part = File(target.path + ".part").also { it.writeText("resume") }
        val restart = File(target.path + ".restart")
        java.io.RandomAccessFile(restart, "rw").use { it.setLength(track.bytes) }
        assertEquals(0L, assets.audioResource(track, "test").remaining)
        val task = LocalTask(context)
        val result = task.run(track.filename)
        assertEquals(0, task.attempts)
        assertTrue(result is ListenableWorker.Result.Failure)
        assertTrue(result.outputData.getString("message").orEmpty().contains("重新下载"))
        assertEquals("resume", part.readText())
        assertFalse(restart.exists())
        assertEquals(track.bytes - 6, assets.audioResource(track, "test").remaining)
    }

    @Test fun localInstallRejectsInvalidBankAndReturnsToDownloadState() {
        val assets = Assets(context)
        java.io.RandomAccessFile(assets.bankFile, "rw").use { it.setLength(Assets.BANK_SIZE) }
        assertEquals(0L, assets.bankResource().remaining)
        val task = LocalTask(context)
        val result = task.run(BANK)
        assertEquals(0, task.attempts)
        assertTrue(result is ListenableWorker.Result.Failure)
        assertFalse(PaperBank(context).ready)
        assertEquals(Assets.BANK_SIZE, Assets(context).bankResource().remaining)
    }

    @Test fun localInstallRechecksSpaceThenRestartsAndCommitsBankOnce() {
        val zip = File(tooling, Assets.BANK_NAME)
        assumeTrue(zip.isFile)
        val assets = Assets(context)
        val complete = zip.copyTo(File(assets.bankFile.path + ".restart"))
        val task = LocalTask(context)
        val blocks = (BankArchive.MIN_SPACE / ShadowStatFs.BLOCK_SIZE).toInt()
        try {
            assertEquals(0L, assets.bankResource().remaining)
            ShadowStatFs.registerStats(context.filesDir, blocks * 2, blocks - 1, blocks - 1)
            val blocked = task.run(BANK)
            assertTrue(blocked is ListenableWorker.Result.Failure)
            assertTrue(blocked.outputData.getString("message").orEmpty().contains("空间不足"))
            assertEquals(Assets.BANK_HASH, Assets.sha256(complete))
            assertFalse(PaperBank(context).ready)
            ShadowStatFs.registerStats(context.filesDir, blocks * 2, blocks, blocks)
            assertEquals(ListenableWorker.Result.success(), task.run(BANK))
            assertTrue(PaperBank(context).ready)
            assertFalse(complete.exists())
            assertFalse(assets.bankFile.exists())
            ShadowStatFs.registerStats(context.filesDir, blocks * 2, 0, 0)
            assertEquals(ListenableWorker.Result.success(), task.run(BANK))
            assertEquals(168, PaperRepository(context, Assets(context)).cachedKeys().size)
            assertEquals(0, task.attempts)
        } finally { ShadowStatFs.unregisterStats(context.filesDir) }
    }

    @Test fun verifiedResumeSurvivesFailedAtomicMove() = checkBlockedMove(resume = true)

    @Test fun verifiedRestartSurvivesFailedAtomicMove() = checkBlockedMove(resume = false)

    private fun checkBlockedMove(resume: Boolean) {
        MockWebServer().use { server ->
            server.start()
            val client = okhttp3.OkHttpClient.Builder().addInterceptor { chain ->
                chain.proceed(chain.request().newBuilder().url(server.url("/file")).build())
            }.build()
            val assets = Assets(context, client)
            // A non-empty directory blocks the local rename even under a privileged test user.
            val target = File(context.cacheDir, "blocked.bin").apply { mkdirs() }
            val sentinel = File(target, "keep").also { it.writeText("unchanged") }
            val part = File(target.path + ".part").also { it.writeText("ab") }
            val restart = File(target.path + ".restart")
            val hash = Assets.sha256(File(context.cacheDir, "whole.bin").also { it.writeText("abcd") })
            val urls = listOf("https://one.example/file", "https://two.example/file")
            server.enqueue(if (resume) MockResponse().setResponseCode(206)
                .addHeader("Content-Range", "bytes 2-3/4").setBody("cd") else MockResponse().setBody("abcd"))
            server.enqueue(MockResponse().setResponseCode(503))
            val error = assertThrows(IllegalStateException::class.java) {
                assets.download(target, urls, 4, hash) {}
            }
            assertEquals(1, server.requestCount)
            assertEquals("bytes=2-", server.takeRequest().getHeader("Range"))
            assertEquals("unchanged", sentinel.readText())
            assertEquals("abcd", (if (resume) part else restart).readText())
            if (!resume) assertEquals("ab", part.readText())
            assertEquals(4L, assets.pendingBytes(target, 4))
            assertFalse(AssetWorker.shouldRetry(error, 0))

            assertTrue(sentinel.delete())
            assertTrue(target.delete())
            // A new instance with no mirrors must re-verify and publish the staged bytes offline.
            assertEquals("abcd", Assets(context).download(target, emptyList(), 4, hash) {}.readText())
            assertFalse(part.exists())
            assertFalse(restart.exists())
        }
    }

    @Test fun verifiedAudioBlockedOnDiskNeedsNoNetworkRetry() {
        val sample = File(tooling, "cet4-2025-12-set1.m4a")
        assumeTrue(sample.isFile)
        val assets = Assets(context)
        val track = assets.manifest.tracks.values.single { it.filename == sample.name }
        val target = assets.audioFile(track).apply { mkdirs() }
        val sentinel = File(target, "keep").also { it.writeText("unchanged") }
        val staged = sample.copyTo(File(target.path + ".restart"))
        fun runWorker() = runBlocking {
            TestListenableWorkerBuilder<AssetWorker>(context)
                .setInputData(workDataOf("asset" to track.filename, "title" to "测试听力")).build().doWork()
        }
        val result = runWorker()
        assertTrue(result is ListenableWorker.Result.Failure)
        assertTrue(result.outputData.getString("message").orEmpty().contains("本机"))
        assertEquals(track.sha256, Assets.sha256(staged))
        assertTrue(sentinel.delete())
        assertTrue(target.delete())
        assertEquals(ListenableWorker.Result.success(), runWorker())
        assertEquals(target, assets.verifiedAudio(track))
        assertFalse(staged.exists())
    }

    @Test fun recoverVerifiedReplacementAfterProcessDeathWithoutNetwork() {
        val target = File(context.cacheDir, "killed.bin")
        val part = File(target.path + ".part").also { it.writeText("ab") }
        val restart = File(target.path + ".restart").also { it.writeText("abcd") }
        val expected = Assets.sha256(restart)
        val assets = Assets(context)
        assertEquals(0L, Resource("audio", "test", 4, partial = assets.pendingBytes(target, 4)).remaining)
        assertEquals("abcd", assets.download(target, emptyList(), 4, expected) {}.readText())
        assertFalse(restart.exists())
        assertFalse(part.exists())
    }

    @Test fun diskPressureIsNotRetriedAsANetworkFailure() {
        val full = java.io.IOException("write failed: ENOSPC")
        assertFalse(AssetWorker.shouldRetry(IllegalStateException("download", full), 0))
        assertFalse(AssetWorker.shouldRetry(java.io.IOException("EDQUOT"), 0))
        assertTrue(AssetWorker.shouldRetry(java.io.IOException("timeout"), 1))
        assertFalse(AssetWorker.shouldRetry(java.io.IOException("timeout"), 2))
        val shortage = assertThrows(OfflineSpaceException::class.java) {
            OfflineStorage.requireSpace(context, context.cacheDir, 1L shl 55)
        }
        assertTrue(shortage.message!!.contains("MiB"))
        MockWebServer().use { server ->
            server.start()
            val client = okhttp3.OkHttpClient.Builder().addInterceptor { chain ->
                chain.proceed(chain.request().newBuilder().url(server.url("/fixture")).build())
            }.build()
            val target = File(context.cacheDir, "pressure.bin")
            val partial = File(target.path + ".part").also { it.writeText("ab") }
            repeat(2) { server.enqueue(MockResponse().setBody("abcd")) }
            val failure = assertThrows(java.io.IOException::class.java) {
                Assets(context, client).download(target, listOf("https://one.example/s", "https://two.example/s"), 4, "") {
                    throw full
                }
            }
            assertSame(full, failure)
            assertEquals(1, server.requestCount)
            assertEquals("ab", partial.readText())
            assertFalse(File(target.path + ".restart").exists())
        }
    }

    @Test fun pausedDownloadCanResumeWithExactRangeAndWithoutLosingBytes() {
        MockWebServer().use { server ->
            server.start()
            val http = okhttp3.OkHttpClient.Builder().addInterceptor { chain ->
                chain.proceed(chain.request().newBuilder().url(server.url("/sample")).build())
            }.build()
            val assets = Assets(context, http)
            val output = File(context.cacheDir, "resume.bin")
            val bytes = ByteArray(200000) { (it % 97).toByte() }
            val original = File(context.cacheDir, "original.bin").also { it.writeBytes(bytes) }
            val hash = Assets.sha256(original)
            val urls = listOf("https://example.org/audio")
            server.enqueue(MockResponse().setBody(okio.Buffer().write(bytes)))
            assertThrows(java.util.concurrent.CancellationException::class.java) {
                assets.download(output, urls, bytes.size.toLong(), hash) { throw java.util.concurrent.CancellationException() }
            }
            assertFalse(output.exists())
            val offset = File(output.path + ".part").length().toInt()
            assertTrue(offset in 1 until bytes.size)
            server.takeRequest()
            server.enqueue(MockResponse().setResponseCode(206)
                .addHeader("Content-Range", "bytes $offset-199999/200001").setBody("bad range"))
            server.enqueue(MockResponse().setResponseCode(206)
                .addHeader("Content-Range", "bytes $offset-199999/200000")
                .setBody(okio.Buffer().write(bytes, offset, bytes.size - offset)))
            assets.download(output, urls + "https://second.example.org/audio", bytes.size.toLong(), hash) {}
            assertEquals("bytes=$offset-", server.takeRequest().getHeader("Range"))
            assertEquals("bytes=$offset-", server.takeRequest().getHeader("Range"))
            assertArrayEquals(bytes, output.readBytes())
            assertFalse(File(output.path + ".part").exists())
        }
    }

    @Test fun realArchiveAndSinglePapersAgree() {
        val zip = File(tooling, Assets.BANK_NAME)
        assumeTrue("Supply the official fixture under android_native/.tooling", zip.isFile)
        assertEquals(Assets.BANK_HASH, Assets.sha256(zip))
        val assets = Assets(context)
        val repo = PaperRepository(context, assets)
        val bank = repo.bank
        zip.copyTo(assets.bankFile, overwrite = true)
        assertEquals(0L, Resource(BANK, "全部真题与题图", Assets.BANK_SIZE, partial = assets.bankPartial()).remaining)
        val worker = TestListenableWorkerBuilder<AssetWorker>(context)
            .setInputData(workDataOf("asset" to BANK, "title" to "全部真题与题图")).build()
        val result = runBlocking { worker.doWork() }
        assertEquals(ListenableWorker.Result.success(), result)
        assertFalse(assets.bankFile.exists())
        assertTrue(bank.ready)
        assertEquals(168, repo.cachedKeys().size)
        val papers = File(tooling, "fixtures/content/papers")
        val images = mutableSetOf<String>()
        val available = mutableListOf<String>()
        var total = 0
        for (header in repo.catalog) {
            val offline = repo.open(header.key)
            val remote = PaperJson.parse(header, File(papers, header.key + ".json").readText())
            val key = header.key
            assertEquals(key, remote.header.audio, offline.header.audio)
            assertEquals(key, remote.examReady(), offline.examReady())
            if (offline.examReady()) {
                available.add(header.exam)
                assertTrue(key, repo.hasFigures(offline))
                if (header.exam == "kaoyan") assertTrue(key, objective(offline) in 1.0..60.0)
                else {
                    assertNotNull(key, assets.manifest.find(offline.header.audio))
                    assertEquals(key, 497.0, objective(offline), .001)
                }
            }
            assertEquals(key, remote.parts.map { it.id }, offline.parts.map { it.id })
            assertEquals(key, remote.transcript, offline.transcript)
            for ((part, other) in remote.parts.zip(offline.parts)) {
                assertEquals(key + part.id, part.passages, other.passages)
                assertEquals(key, part.items.map { it.uid }, other.items.map { it.uid })
                for ((a,b) in part.items.zip(other.items)) {
                    assertEquals(a.uid, a.options, b.options)
                    assertEquals(a.uid, a.answer, b.answer)
                    assertEquals(a.uid, a.images, b.images)
                    assertEquals(a.uid, a.explanation, b.explanation)
                    images.addAll(a.images)
                    total++
                }
                part.passages.forEach { images.addAll(it.images) }
            }
        }
        assertEquals(mapOf("cet4" to 46, "cet6" to 49, "kaoyan" to 46), available.groupingBy { it }.eachCount())
        assertEquals(8341, total)
        assertEquals(46, images.size)
        assertTrue(images.all { bank.image(it)?.isFile == true })
        bank.clear()
        assertFalse(bank.ready)
    }

    @Test fun realTrackVerifiesBeforePlayingAndCorruptionIsRemoved() {
        val audio = File(tooling, "cet4-2025-12-set1.m4a")
        assumeTrue(audio.isFile)
        val assets = Assets(context)
        val track = assets.manifest.tracks.values.single { it.filename == audio.name }
        val file = audio.copyTo(assets.audioFile(track), overwrite = true)
        assertEquals(file, assets.verifiedAudio(track))
        val groups = Listening.cues(assets.asset("cet4ListeningCues.json"), "cet4-2025-12-1", track.duration)
        assertEquals(8, groups.size)
        java.io.RandomAccessFile(file, "rw").use { data ->
            val previous = data.read()
            data.seek(0)
            data.write(previous xor 1)
        }
        assertNull(assets.verifiedAudio(track))
        assertFalse(file.exists())
    }

    @org.robolectric.annotation.GraphicsMode(org.robolectric.annotation.GraphicsMode.Mode.NATIVE)
    @Test fun paperAndQuestionImageRemainUsableAfterNetworkStops() {
        val base = File(tooling, "fixtures/content")
        val id = "1998-kaoyan-historical"
        val article = File(base, "papers/$id.json")
        assumeTrue(article.isFile)
        val server = MockWebServer()
        server.start()
        val image = "d53f27f88fc028ce0fb938207b8596cd92cc931d260940b5fdc222e67529bf50.jpg"
        val expected = File(base, "images/$image")
        var offline = false
        val http = okhttp3.OkHttpClient.Builder().addInterceptor { chain ->
            check(!offline) { "Unexpected network access in offline mode" }
            val path = chain.request().url.encodedPath
            chain.proceed(chain.request().newBuilder().url(server.url(path)).build())
        }.build()
        val repo = PaperRepository(context, Assets(context, http))
        try {
            repo.clearSingles()
            server.enqueue(MockResponse().setBody(article.readText()))
            server.enqueue(MockResponse().setBody("Unavailable"))
            server.enqueue(MockResponse().setBody(okio.Buffer().write(expected.readBytes())))
            val paper = repo.open(id)
            assertThrows(IllegalArgumentException::class.java) { repo.cacheFigures(paper) }
            assertFalse(id in repo.cachedKeys())
            repo.cacheFigures(paper)
            assertEquals(3, server.requestCount)
            assertTrue(server.takeRequest().path!!.endsWith("/papers/$id.json"))
            assertTrue(server.takeRequest().path!!.endsWith("/images/$image"))
            offline = true
            val fresh = PaperRepository(context, Assets(context, http))
            assertTrue(id in fresh.cachedKeys())
            val reopened = fresh.open(id)
            assertEquals(paper, reopened)
            fresh.cacheFigures(reopened)
            assertArrayEquals(expected.readBytes(), fresh.figure(image)!!.readBytes())
        } finally { repo.clearSingles(); server.shutdown() }
    }

    @Test fun realDictionariesOpenFromDisk() {
        val folder = File(tooling, "fixtures/content/dicts")
        assumeTrue(folder.exists())
        val assets = Assets(context)
        assets.books.forEach { book ->
            File(folder, book.id + ".json").copyTo(assets.dictionaryFile(book), true)
            assertEquals(book.bytes, assets.dictionaryFile(book).length())
            assertEquals(book.length, assets.dictionary(book).size)
        }
    }
}
