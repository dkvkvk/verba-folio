package io.github.dkvkvk.verbafolio

import android.graphics.Bitmap
import androidx.core.content.edit
import androidx.core.view.drawToBitmap
import androidx.core.view.allViews
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.lifecycle.ViewModelProvider
import androidx.work.testing.WorkManagerTestInitHelper
import androidx.work.NetworkType
import androidx.work.WorkInfo
import androidx.work.WorkManager
import io.github.dkvkvk.verbafolio.data.OfflineQueue
import io.github.dkvkvk.verbafolio.data.Crypto
import io.github.dkvkvk.verbafolio.data.status
import io.github.dkvkvk.verbafolio.data.Resource
import kotlinx.coroutines.runBlocking
import androidx.work.testing.SynchronousExecutor
import io.github.dkvkvk.verbafolio.ui.*
import io.github.dkvkvk.verbafolio.domain.*
import androidx.compose.ui.geometry.Offset
import org.junit.*
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Robolectric
import org.robolectric.Shadows
import org.robolectric.RuntimeEnvironment
import io.github.dkvkvk.verbafolio.data.ListeningService
import android.content.ComponentName
import android.content.Intent
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowStatFs
import org.robolectric.annotation.GraphicsMode
import java.io.File
import kotlinx.serialization.json.*

// Robolectric does not launch AndroidX Startup's provider on every host.
class TestApp : android.app.Application() {
    private val case = java.util.UUID.randomUUID().toString()
    override fun getFilesDir() = File(super.getFilesDir(), case).apply { mkdirs() }
    override fun getDatabasePath(name: String) = File(File(filesDir, "db").apply { mkdirs() }, name)
    override fun getSharedPreferences(name: String?, mode: Int) =
        super.getSharedPreferences(if (name == "folio") "$name-$case" else name, mode)

    override fun onCreate() {
        super.onCreate()
        // Keep screen tests local and independent, including hosts that reuse test data directories.
        deleteDatabase("folio-learning.db")
        getSharedPreferences("folio", MODE_PRIVATE).edit { putInt("tour-version", 1) }
        val manifest = File(filesDir, "study-assets/listening-manifest.json")
        manifest.parentFile!!.mkdirs()
        assets.open("listening-manifest.json").use { source -> manifest.outputStream().use { source.copyTo(it) } }
        WorkManagerTestInitHelper.initializeTestWorkManager(this, androidx.work.Configuration.Builder()
            .setExecutor(SynchronousExecutor()).setTaskExecutor(SynchronousExecutor()).build())
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(application = TestApp::class, sdk = [34], qualifiers = "zh-rCN-w390dp-h844dp-port-xhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class PhoneTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val model get() = ViewModelProvider(compose.activity)[FolioModel::class.java]

    @After fun closeWorkManager() {
        Assert.assertSame(compose.activity.application, model.getApplication<android.app.Application>())
        val lifetime = model.lifetime
        compose.activityRule.scenario.close()
        compose.waitUntil(15000) {
            Shadows.shadowOf(android.os.Looper.getMainLooper()).idle()
            lifetime.isCompleted
        }
        WorkManagerTestInitHelper.closeWorkDatabase()
    }

    private fun capture(name: String, sheet: Boolean = false) {
        val output = File("build/reports/screens/$name.png")
        output.parentFile!!.mkdirs()
        compose.waitForIdle()
        val bitmap = compose.runOnIdle {
            val base = compose.activity.window.decorView.drawToBitmap()
            if (sheet) {
                val dialog = checkNotNull(org.robolectric.shadows.ShadowDialog.getLatestDialog().window)
                dialog.decorView.draw(android.graphics.Canvas(base))
            }
            base
        }
        output.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        Assert.assertTrue(bitmap.width > 0 && bitmap.height > 0)
    }

    private fun selectBackup(archive: JsonObject, password: String = "", entered: String = password, name: String = "preview-test.json") {
        val file = File(compose.activity.application.filesDir, name)
        val payload = if (password.isEmpty()) archive else Crypto.encrypt(archive, password)
        file.writeBytes(Crypto.bytes(payload, Crypto.BACKUP_LIMIT))
        compose.runOnIdle { model.import(android.net.Uri.fromFile(file), entered) }
        compose.waitUntil(15000) { !model.loading.value }
        compose.waitForIdle()
    }

    @Test @Config(qualifiers = "zh-rCN-w360dp-h640dp-port-xhdpi")
    fun oldArchiveUnlocksOnSmallPhone() = loginAndSync(false)

    @Test @Config(qualifiers = "zh-rCN-w360dp-h640dp-port-xhdpi")
    fun cloudAccountSyncNeedsNoExtraFields() = loginAndSync(true)

    @Test @Config(qualifiers = "zh-rCN-w360dp-h640dp-port-xhdpi")
    fun signedInAccountFromHome() {
        compose.runOnIdle {
            model.page.value = Destination.Today
            model.cloud.view.value = CloudView(account = "轻松同步 · 已登录", mode = "account",
                report = "同步完成，云端内容一致。", stays = true, automatic = true, unlocked = true)
        }
        compose.onNodeWithTag("home-account").assertTextEquals("我的账号").performClick()
        compose.onNodeWithText("开始同步").assertDoesNotExist()
        compose.onNodeWithText("立即同步").assertDoesNotExist()
        compose.onNodeWithText("删除账号").assertDoesNotExist()
        compose.onNodeWithText("同步口令", substring = true).assertDoesNotExist()
        capture("account-android", sheet = true)
        compose.onNodeWithText("同步与账号设置").performClick()
        compose.onNodeWithText("历史版本").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("删除账号").performScrollTo().assertIsDisplayed()
    }

    private fun loginAndSync(managed: Boolean) {
        model.cloud.registrationEmail.value = true
        compose.runOnIdle { model.page.value = Destination.Settings }
        compose.onNodeWithText("账号登录与云同步").performScrollTo().performClick()
        compose.onNodeWithText("GitHub Gist").assertDoesNotExist()
        compose.onNodeWithText("更多备份方式").performScrollTo().performClick()
        compose.onNodeWithText("GitHub Gist").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("收起更多备份方式").performScrollTo().performClick()
        compose.onNodeWithText("与其他设备相同的同步口令").assertDoesNotExist()
        compose.onNodeWithText("登录 / 注册").performScrollTo().performClick()
        compose.onNodeWithText("用户名或邮箱").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("服务地址").assertDoesNotExist()
        compose.onNodeWithText("高级设置").assertDoesNotExist()
        compose.onNodeWithText("注册").performScrollTo().performClick()
        compose.onNodeWithText("邀请码").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("邮箱验证码").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("获取验证码").assertIsNotEnabled()
        compose.onNodeWithText("确认登录密码").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("创建账号").performScrollTo().assertIsNotEnabled()
        compose.onNodeWithText("忘记密码").performScrollTo().performClick()
        compose.onNodeWithText("邀请码").assertDoesNotExist()
        compose.onNodeWithText("恢复码").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("返回登录").performScrollTo().performClick()
        okhttp3.mockwebserver.MockWebServer().use { server ->
            server.start()
            val grant = buildJsonObject {
                put("access", "a".repeat(43)); put("refresh", "b".repeat(43)); put("expires_in", 900)
                put("device", "c".repeat(32)); put("archive", "d".repeat(32))
                put("username", "学习测试")
                put("sync_mode", if (managed) "account" else "passphrase")
            }
            val secret = if (managed) "3".repeat(64) else "fresh-secret"
            val key = buildJsonObject {
                put("key", secret)
                put("key_id", java.security.MessageDigest.getInstance("SHA-256").digest(secret.encodeToByteArray())
                    .joinToString("") { "%02x".format(it.toInt() and 255) })
                put("archive", grant.str("archive"))
            }
            val etag = "\"" + "e".repeat(32) + "\""
            val ciphertext = Crypto.encrypt(roundArchive(), secret).toString()
            val calls = java.util.concurrent.CopyOnWriteArrayList<String>()
            server.dispatcher = object : okhttp3.mockwebserver.Dispatcher() {
                override fun dispatch(request: okhttp3.mockwebserver.RecordedRequest): okhttp3.mockwebserver.MockResponse {
                    val response = okhttp3.mockwebserver.MockResponse().setHeader("Content-Type", "application/json")
                    val path = request.method + " " + request.path
                    calls.add(path)
                    return when (path) {
                        "POST /v1/accounts/login" -> response.setBody(grant.toString())
                        "POST /v1/accounts/delete" -> response.setBody("""{"ok":true}""")
                        "GET /v1/archive/key" -> response.setBody(key.toString())
                        "GET /v1/archive" -> response.setHeader("ETag", etag).apply {
                            if (request.getHeader("If-None-Match") == etag) setResponseCode(304) else setBody(ciphertext)
                        }
                        else -> response.setResponseCode(400)
                    }
                }
            }
            fun fill(label: String, text: String) {
                compose.onNodeWithText(label).performScrollTo().performTextReplacement(text)
            }
            fill("用户名或邮箱", "device-test")
            fill("登录密码", "temporary-login-password")
            compose.onNodeWithText("登录").performScrollTo().assertIsEnabled()
            model.cloud.createApi = { io.github.dkvkvk.verbafolio.data.VerbaApi(server.url("/").toString()) }
            compose.onNodeWithText("登录").performScrollTo().performClick()
            compose.waitUntil(15000) { !model.cloud.view.value.busy }
            Assert.assertTrue(model.cloud.view.value.report, model.cloud.view.value.account.isNotEmpty())
            compose.onNodeWithText("首次创建请再次输入").assertDoesNotExist()
            compose.onNodeWithText("删除账号").assertDoesNotExist()
            if (managed) compose.onNodeWithText("同步口令", substring = true).assertDoesNotExist()
            else {
                fill("原同步口令", secret)
                compose.onNodeWithText("解锁").performScrollTo().performClick()
            }
            compose.onNodeWithText("开始同步").assertDoesNotExist()
            compose.onNodeWithText("立即同步").assertDoesNotExist()
            compose.waitUntil(15000) {
                Shadows.shadowOf(android.os.Looper.getMainLooper()).idleFor(100, java.util.concurrent.TimeUnit.MILLISECONDS)
                model.cloud.prompt.value != null || (!model.cloud.view.value.busy &&
                    model.archive.value.obj("snapshot").rows("vocabulary").any { it.str("term") == "address" })
            }
            Assert.assertNull(model.cloud.prompt.value)
            compose.onNodeWithText("Verba 云同步预览").assertDoesNotExist()
            Assert.assertTrue(model.cloud.view.value.automatic)
            Assert.assertEquals(managed, "GET /v1/archive/key" in calls)
            Assert.assertTrue("GET /v1/archive" in calls)
            val original = model.archive.value
            if (managed) {
                selectBackup(roundArchive(listOf("another")), secret, entered = "", name = "verba-before-account-recovery.json")
                Assert.assertNotNull(model.preview.value)
                compose.runOnIdle { model.finishImport(false) }
                compose.waitForIdle()
                Assert.assertEquals(original, model.archive.value)
            }
            compose.onNodeWithText("同步与账号设置").performScrollTo().performClick()
            compose.onNodeWithText("删除账号").performScrollTo().performClick()
            compose.onNodeWithText("取消").performScrollTo().performClick()
            Assert.assertFalse("POST /v1/accounts/delete" in calls)
            compose.onNodeWithText("删除账号").performScrollTo().performClick()
            fill("当前登录密码", "temporary-login-password")
            compose.onNodeWithText("确认删除账号").performScrollTo().performClick()
            compose.waitUntil(15000) { !model.cloud.view.value.busy }
            Assert.assertTrue(model.cloud.view.value.report, model.cloud.view.value.account.isEmpty())
            Assert.assertEquals(original, model.archive.value)
            Assert.assertEquals(1, calls.count { it == "POST /v1/accounts/delete" })
            Assert.assertFalse("PUT /v1/archive" in calls)
        }
    }

    @Test @Config(qualifiers = "zh-rCN-w360dp-h640dp-port-xhdpi")
    fun previewRequiresConfirmationAndRejectsStaleStateAndWrongPassword() {
        compose.runOnIdle { model.page.value = Destination.Settings }
        compose.onNodeWithTag("touch-feedback").performScrollTo().assertIsOn().performClick().assertIsOff()
        Assert.assertFalse(model.prefs.getBoolean("touch-feedback", true))
        compose.onNodeWithText("本机学习档案概览").performScrollTo().assertIsDisplayed()
        val original = model.archive.value
        selectBackup(roundArchive())
        Assert.assertEquals("明文备份 · preview-test.json", model.preview.value?.source)
        compose.onNodeWithText("明文备份 · preview-test.json").assertExists()
        compose.onNodeWithText("词卡 · 新增 1 · 更新 0").assertExists()
        compose.onNodeWithText("取消").performClick()
        Assert.assertEquals(original, model.archive.value)
        selectBackup(roundArchive(), "preview-secret", "wrong")
        compose.onNodeWithText("确认合并").assertDoesNotExist()
        Assert.assertEquals(original, model.archive.value)
        selectBackup(roundArchive(), "preview-secret")
        compose.onNodeWithText("加密备份 · preview-test.json").assertExists()
        compose.onNodeWithText("口令错误，或加密档案已经损坏。").assertDoesNotExist()
        compose.runOnIdle { model.collect("another", definition = "另一个") }
        compose.waitUntil(10000) { model.archive.value != original }
        compose.onNodeWithText("确认合并").performClick()
        compose.waitUntil(10000) { !model.loading.value }
        Assert.assertEquals("another", model.archive.value.obj("snapshot").rows("vocabulary").single().str("term"))
        selectBackup(roundArchive(), "preview-secret")
        compose.onNodeWithText("预览后本机档案已变化，请重新选择文件。").assertDoesNotExist()
        capture("archive-preview", sheet = true)
        compose.onNodeWithText("确认合并").performClick()
        compose.waitUntil(10000) { model.archive.value.obj("snapshot").rows("vocabulary").size == 2 }
        compose.onNodeWithText("确认合并").assertDoesNotExist()
        selectBackup(roundArchive())
        compose.onNodeWithText("词卡 · 新增 0 · 更新 0").assertExists()
        compose.onNodeWithText("取消").performClick()
    }

    @Test @Config(qualifiers = "zh-rCN-w360dp-h640dp-port-xhdpi")
    fun smartRoundCompletesThreeTasksInPlaceAndUpdatesWidget() {
        val key = "cet4-2025-12-1"
        val fixture = File("../.tooling/fixtures/content/papers/$key.json")
        Assume.assumeTrue(fixture.isFile)
        val app = compose.activity.application
        val cache = File(app.filesDir, "papers-sections-1").apply { mkdirs() }
        fixture.copyTo(File(cache, "$key.json"), overwrite = true)
        File(cache, "$key.ready").writeText("ok")
        val question = model.repository.open(key, localOnly = true).parts.first { it.type == "reading1" }.items.first()
        val archive = roundArchive {
            putJsonArray("attempts") {
                addJsonObject {
                    put("uid", question.uid); put("paper_key", key); put("answer", question.answer)
                    put("chosen", question.options.first { it.key != question.answer }.key); put("submitted_at", 10)
                }
            }
            putJsonArray("compositions") {
                addJsonObject {
                    put("paper_key", key); put("uid", "$key:writing:1"); put("draft", "First draft")
                    put("customPrompt", "Our library"); put("type", "writing"); put("updated_at", 12)
                }
            }
        }
        compose.runOnIdle { model.selectExam("cet4"); model.page.value = Destination.Settings }
        selectBackup(archive)
        compose.onNodeWithText("确认合并").performClick()
        compose.waitUntil(10000) { Review.mistakes(model.archive.value).size == 1 }
        compose.runOnIdle { model.page.value = Destination.Today; model.mode.value = "dark" }
        compose.onNodeWithTag("round-10").performScrollTo().performClick()
        compose.waitUntil(15000) { model.rounds.active.value != null }
        val run = checkNotNull(model.rounds.active.value)
        Assert.assertEquals(1, run.plan.mistakes.size)
        compose.onNodeWithText("翻看释义").performScrollTo().performClick()
        compose.onNodeWithText("记得").performScrollTo().performClick()
        compose.waitUntil(10000) { compose.onAllNodesWithText("继续下一项").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("继续下一项").performClick()
        compose.onNodeWithTag("round-option-" + question.answer).performScrollTo().performClick()
        compose.waitUntil(10000) { compose.onAllNodesWithText("继续下一项").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("继续下一项").performClick()
        compose.onNodeWithTag("round-draft").performTextReplacement("Second draft")
        compose.onNodeWithText("完成练习").performScrollTo().assertIsDisplayed().performClick()
        compose.waitUntil(10000) { compose.onAllNodesWithText("本轮小结").fetchSemanticsNodes().isNotEmpty() && !run.busy }
        compose.onNodeWithText("温故 1 词 · 客观题正确率 100%（1/1）", substring = true).assertIsDisplayed()
        capture("smart-round")
        compose.waitUntil(10000) { model.archive.value.obj("web_records").rows("compositions").single().num("completed_at") > 0 }
        val updated = model.archive.value
        Assert.assertEquals("Second draft", updated.obj("web_records").rows("compositions").single().str("draft"))
        Assert.assertTrue(Review.mistakes(updated).single().mastered)
        Assert.assertTrue(updated.obj("snapshot").rows("vocabulary").single().num("due") > 0)
        Assert.assertTrue(app.status(updated).target.startsWith("今日一轮已完成"))
        compose.onNodeWithText("返回今日日课").performClick()
        compose.onNodeWithText("本轮已完成 · 用时", substring = true).assertExists()
    }

    @Test fun offlineFirstLaunchCanCompleteARecommendedReading() {
        compose.onNodeWithTag("round-15").performScrollTo().performClick()
        compose.waitUntil(15000) { model.rounds.active.value != null }
        val run = checkNotNull(model.rounds.active.value)
        Assert.assertTrue(run.plan.focus is RoundFocus.ReadingText)
        repeat(run.plan.cards.size) {
            compose.onNodeWithText("翻看释义").performScrollTo().performClick()
            compose.onNodeWithText("还不熟").performScrollTo().performClick()
            compose.waitUntil(10000) { compose.onAllNodesWithText("还不熟").fetchSemanticsNodes().isEmpty() }
        }
        if (run.plan.cards.isNotEmpty()) compose.onNodeWithText("继续下一项").performClick()
        compose.onNodeWithText("完成阅读").performScrollTo().performClick()
        compose.waitUntil(10000) { compose.onAllNodesWithText("本轮小结").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("客观题正确率 —", substring = true).assertExists()
    }

    private fun studio(wide: Boolean) {
        compose.onNodeWithText("真题").performClick()
        compose.onNodeWithText("写译专项").performClick()
        compose.waitUntil(15000) { compose.onAllNodesWithTag("studio-task-0").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("六级 ▾").assertIsDisplayed()
        compose.onNodeWithTag("studio-task-0").assertTextContains("六级", substring = true).performClick()
        if (!wide) {
            compose.onNodeWithTag("studio-prompt-toggle").performClick()
            compose.onNodeWithText("查看题目").assertExists()
            compose.onNodeWithTag("studio-draft").performScrollTo().assertIsDisplayed()
            compose.onNodeWithText("查看题目").performScrollTo().performClick()
            compose.onNodeWithText("收起题目").assertExists()
        }
        compose.onNodeWithTag("studio-draft").performTextReplacement("A student who finishes a laboratory class at nine often has a simple problem. Where can she find a quiet desk and a warm meal?\n\nI propose that our university open an evening study room beside the library.")
        compose.onNodeWithText("高分表达").performScrollTo().assertIsDisplayed()
        capture(if (wide) "tablet-writing" else "phone-writing")
        compose.onNodeWithText("保存稿件").performScrollTo().performClick()
        compose.onNodeWithText("完成与复盘").performScrollTo().performClick()
        compose.onNodeWithText("记录自评").performScrollTo().performClick()
        compose.onNodeWithText("历史趋势",substring=true).assertExists()
    }
    @Test fun syncedScorecardShowsDraftAndAcceptsAssessmentWithoutPaperCache() {
        val key = "cet4-2025-12-1"
        val row = ExamCheckpoint(key, "cet4", drafts = mapOf("$key:writing:1" to "An offline draft"))
            .result(fullPaper("cet4"), 100.0)
        compose.runOnIdle { model.hall.open(key, result = row) }
        compose.waitUntil(10000) { model.hall.view.value?.report != null }
        compose.onNodeWithTag("exam-report").performScrollToNode(hasText("An offline draft"))
        compose.onNodeWithText("An offline draft").assertIsDisplayed()
        compose.onNodeWithTag("exam-report").performScrollToIndex(0)
        compose.onNodeWithText("写译五维自评").performClick()
        compose.onNodeWithTag("exam-report").performScrollToNode(hasText("保存自评并估分"))
        compose.onNodeWithText("保存自评并估分").performScrollTo().performClick()
        compose.waitUntil(10000) { model.hall.view.value?.report?.containsKey("total") == true }
        compose.runOnIdle {
            Assert.assertEquals(0.0, model.hall.view.value!!.report!!.num("total"), .001)
            model.hall.leave()
        }
    }

    @Test fun missingPaperKeepsCheckpointUntilExplicitAbandon() {
        val pending = ExamCheckpoint("missing-paper", "cet4", resumed = true, drafts = mapOf("task" to "draft"))
        compose.runOnIdle { model.hall.open(pending.key, pending) }
        compose.waitUntil(10000) { model.hall.view.value?.message?.isNotBlank() == true }
        compose.onNodeWithText("中途续考").assertExists()
        compose.onNodeWithText("复习").assertDoesNotExist()
        compose.onNodeWithText("放弃本次模考").performClick()
        compose.onNodeWithText("保留断点").performClick()
        compose.runOnIdle { Assert.assertEquals(pending, model.hall.view.value?.checkpoint) }
        compose.onNodeWithText("放弃本次模考").performClick()
        compose.onNodeWithText("确认放弃").performClick()
        compose.onNodeWithText("复习").assertExists()
    }

    @Test fun immersiveExamLocksAndReleasesReview() {
        compose.runOnIdle { model.hall.begin(fullPaper("cet4"), ExamCheckpoint("test","cet4"), null) }
        compose.onNodeWithTag("exam-draft").performTextReplacement("my draft")
        compose.onNodeWithText("复习").assertDoesNotExist()
        compose.onNodeWithText("review-only").assertDoesNotExist()
        compose.onNodeWithTag("reading-chunks").assertDoesNotExist()
        compose.onNodeWithText("错因标签", substring = true).assertDoesNotExist()
        fun advance() {
            compose.onNodeWithTag("exam-next").performClick()
            compose.onNodeWithText("确认").performClick()
        }
        advance()
        compose.onNodeWithTag("exam-draft").assertDoesNotExist()
        compose.onNodeWithText("secret-transcript").assertDoesNotExist()
        compose.onNodeWithText("B 站视频讲解").assertDoesNotExist()
        compose.onAllNodesWithText("A. option-one")[0].performClick()
        advance()
        compose.onNodeWithText("未找到缓存").assertDoesNotExist()
        advance()
        compose.waitUntil(10000) { model.hall.view.value?.report != null }
        compose.onNodeWithText("全真模考成绩单").assertIsDisplayed()
        compose.onNodeWithText("写译待自评").assertExists()
        compose.onNodeWithText("写译五维自评").performClick()
        compose.onNodeWithText("写作 · 0 / 15").assertExists()
        compose.runOnIdle { model.hall.leave() }
    }

    @Test fun importAndReadPersonalArticleWithChunks() {
        compose.onNodeWithText("真题").performClick()
        compose.onNodeWithTag("catalog-tools").performClick()
        compose.onNodeWithText("快速导入英文短文").performClick()
        compose.onNodeWithTag("reading-title").performTextInput("Today")
        compose.onNodeWithTag("reading-body").performTextInput("Address the problem.\n\nAnother line.")
        compose.onNodeWithText("保存并精读").performScrollTo().performClick()
        compose.waitUntil(10000) { model.paper.value?.reading != null }
        compose.onNodeWithText("交卷").assertDoesNotExist()
        compose.onNodeWithText("B 站视频讲解").assertDoesNotExist()
        compose.onNodeWithTag("reading-structure").assertExists()
        compose.onNodeWithTag("reading-chunks").performClick()
        compose.waitUntil(15000) {
            val view = compose.activity.window.decorView.allViews.filterIsInstance<android.widget.TextView>()
                .firstOrNull { it.text.startsWith("Address the problem.") }
            val text = view?.text as? android.text.Spanned
            text?.getSpans(0, 7, android.text.style.UnderlineSpan::class.java)?.isNotEmpty() == true
        }
        compose.onNodeWithTag("passage").performTouchInput { click(Offset(22f, 22f)) }
        compose.onNodeWithText("带原句收入词本").performClick()
        compose.waitUntil(10000) {
            model.archive.value.obj("snapshot").rows("vocabulary").any {
                it.str("term") == "address" && it.rows("contexts").firstOrNull()?.str("sentence") == "Address the problem."
            }
        }
        compose.onNodeWithText("返回").performClick()
        compose.onNodeWithText("背词").performClick()
        compose.onNodeWithTag("vocab-menu").performClick()
        compose.onNodeWithText("熟词僻义与搭配").performScrollTo().performClick()
        compose.onNodeWithText("释义测验").performClick()
        compose.waitUntil(15000) { model.book.value == CHUNK_BOOK && model.bookWords.value.size >= 400 }
        compose.onNodeWithText("释义").assertIsSelected()
        compose.onNodeWithText(model.bookWords.value.first().meaning).performScrollTo().performClick()
        compose.waitUntil(10000) { !model.reviewing.value }
        val entry = model.archive.value.obj("snapshot").rows("vocabulary").first { it.str("term") == "address" }
        Assert.assertEquals("熟词僻义", entry.items("tags").first().toString().trim('"'))
        Assert.assertEquals("Address the problem.", entry.rows("contexts").first().str("sentence"))
    }

    @Test fun frequencyAndBookletControls() {
        compose.onNodeWithText("背词").performClick()
        compose.onNodeWithTag("vocab-menu").performClick()
        compose.onNodeWithText("真题高频词").performScrollTo().performClick()
        compose.waitUntil(15000) { compose.onAllNodesWithTag("generate-deck").fetchSemanticsNodes()
            .any { !it.config.contains(androidx.compose.ui.semantics.SemanticsProperties.Disabled) } }
        compose.onNodeWithTag("generate-deck").performScrollTo().performClick()
        compose.waitUntil(10000) { model.bookWords.value.size == 50 }
        compose.onNodeWithText("复习").performClick()
        compose.onNodeWithTag("review-export-btn").performClick()
        compose.onNodeWithText("带解析复盘版").performScrollTo().performClick()
        compose.onNodeWithText("分享 PDF").performScrollTo().assertIsDisplayed()
    }

    @Test fun widgetRendersAndOpensToday() {
        val context = compose.activity
        val views = io.github.dkvkvk.verbafolio.data.VerbaStatusWidgetProvider.views(context,
            WidgetStatus(6, 20, 4, "距考试 8 天", false))
        val card = views.apply(context, android.widget.FrameLayout(context))
        fun text(id: Int) = card.findViewById<android.widget.TextView>(id).text.toString()
        Assert.assertEquals("今日词卡  6 / 20", text(R.id.widget_words))
        Assert.assertEquals("连续研习  4 天", text(R.id.widget_streak))
        Assert.assertEquals("距考试 8 天", text(R.id.widget_target))
        compose.runOnIdle { card.findViewById<android.view.View>(R.id.widget_card).performClick() }
        Assert.assertEquals(MainActivity.TODAY, Shadows.shadowOf(context.application).nextStartedActivity.action)
    }

    @Test fun reviewHelpersUseLiteralTextAndOfficialFallback() {
        val video = VideoClip("BV0000000009", 3, 79)
        val paths = mutableListOf<String>()
        openVideo(video) { paths += it }
        Assert.assertEquals(listOf("bilibili://video/BV0000000009?page=3&start_progress=79000"), paths)
        openVideo(video) {
            paths += it
            if (it.startsWith("bilibili:")) throw android.content.ActivityNotFoundException()
        }
        Assert.assertEquals("https://m.bilibili.com/video/BV0000000009?p=3&t=79", paths.last())
        val source = "😀 <script>x</script> whoever WHO (aside); provided that, unless—yes—"
        Assert.assertEquals(listOf("WHO", "(aside)", ";", "provided that", "unless", "—yes—"),
            SentenceStructure.ranges(source).map { source.substring(it.first) }.toList())
        val item = RevisionItem(kotlinx.serialization.json.buildJsonObject {
            put("uid", kotlinx.serialization.json.JsonPrimitive("paper:reading1:1"))
        })
        for (key in listOf("q:paper:reading1:1", "s:paper:reading1", "p:paper")) {
            Assert.assertTrue(VideoGuides.hasBinding(setOf(key), item))
        }
        Assert.assertFalse(VideoGuides.hasBinding(setOf("p:other"), item))
    }

    @Test fun videoGuideNeedsSubmissionEvenWithPreviousMistakes() {
        val catalog = compose.activity.assets.open("writing-tasks.json").bufferedReader().use {
            Json.parseToJsonElement(it.readText()).jsonArray.map { row -> row.jsonObject }.distinctBy { row -> row.str("paper_key") }
        }
        Assert.assertTrue(catalog.size >= 168)
        for (row in catalog) {
            val target = VideoTarget(row.str("paper_key"), row.str("title"), "reading1", "阅读", "test", "1")
            val query = java.net.URLDecoder.decode(target.searchUrl(), "UTF-8")
            Assert.assertTrue(query.startsWith("https://search.bilibili.com/all?keyword="))
            Assert.assertTrue(query.contains(row.str("title")) && query.endsWith("第1题 真题讲解"))
        }
        // No optional download fixtures. Drive the production desk, report and drill from a one-question paper.
        val header = PaperHeader(9L, "test-paper", "cet6", "2025 年 12 月六级 · 第 1 套", null, 1)
        val question = Question("test-paper:reading1:1", 1, "reading1", "", "mcq", "Test?", "B", "Explanation",
            listOf(Option("A", "one"), Option("B", "two")))
        val part = Part("reading1", "reading1", "阅读", listOf(question), listOf(Passage("Although we know that (aside);", 0)))
        compose.runOnIdle {
            model.paper.value = Paper(header, listOf(part), "")
            model.part.value = part.id
            model.page.value = Destination.Workbench
        }
        compose.onNodeWithTag("option-1-A").performClick()
        compose.onNodeWithText("B 站视频讲解").assertDoesNotExist()
        compose.onNodeWithTag("reading-structure").assertDoesNotExist()
        compose.onNodeWithTag("reading-chunks").assertDoesNotExist()
        compose.onNodeWithTag("causes:" + question.uid).assertDoesNotExist()
        compose.onNodeWithText("交卷").performClick()
        compose.onNodeWithText("B 站视频讲解").assertDoesNotExist()
        compose.onNodeWithText("确认提交").performClick()
        compose.waitUntil(12000) { model.graded.value.contains(part.id) && Review.mistakes(model.archive.value).isNotEmpty() }
        compose.onNodeWithTag("video-guide:").assertExists()
        compose.onNodeWithText("1 ×").performClick()
        compose.onNodeWithTag("reading-structure").performScrollTo().performClick()
        compose.onNodeWithTag("reading-chunks").assertExists()
        compose.onNodeWithTag("causes:" + question.uid).performScrollTo().performClick()
        compose.onNodeWithText("定位偏差").performScrollTo().performClick()
        compose.waitUntil(10000) {
            val rows = model.archive.value.obj("web_records").obj("mistakeTags")
            MistakeTags.read(rows, question.uid)?.tags == listOf("location")
        }
        compose.onNodeWithTag("video-guide:" + question.uid).performScrollTo().performClick()
        compose.onNodeWithText("去 B 站搜索").assertExists()
        compose.onNodeWithTag("video-input").performScrollTo().performTextInput("BV0000000009")
        compose.onNodeWithText("保存绑定").performScrollTo().performClick()
        compose.waitUntil(12000) { model.archive.value.obj("web_records").rows("videoLinks").size == 1 }
        compose.onNodeWithText("在 B 站打开").assertExists()
        compose.onNodeWithText("收起视频讲解").performScrollTo().performClick()
        compose.runOnIdle {
            model.closePaper()
            model.page.value = Destination.Review
        }
        compose.onNodeWithText("已绑定讲解").performScrollTo().performClick()
        compose.onNodeWithTag("video-guide:" + question.uid).assertExists()
        val round = DrillRound(listOf(DrillItem(Review.mistakes(model.archive.value).single(), question, header.title, "")), 1)
        compose.runOnIdle { model.startDrill(round) }
        compose.onNodeWithText("B 站视频讲解").assertDoesNotExist()
        compose.onNodeWithText("A. one", substring = true).performScrollTo().performClick()
        compose.onNodeWithText("B 站视频讲解").assertDoesNotExist()
        compose.onNodeWithText("交卷").performClick()
        compose.waitUntil(12000) { model.archive.value.obj("web_records").rows("attempts").size == 2 }
        // The store publishes before the main-thread continuation renders the result.
        compose.waitUntil(12000) {
            compose.onAllNodesWithText("正确答案", substring = true).fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithText("正确答案", substring = true).assertExists()
        compose.onNodeWithTag("video-guide:" + question.uid).assertExists()
    }

    @Test fun sprintReviewControls() {
        compose.onNodeWithText("复习").performClick()
        compose.onNodeWithText("智能错题组卷").performClick()
        compose.onNodeWithTag("review-pending-list").performScrollToNode(hasText("开始小测"))
        compose.onNodeWithText("开始小测").performClick()
        compose.waitUntil(5000) { compose.onAllNodesWithText("没有符合条件", substring = true).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("review-tab-2").performClick()
        compose.onNodeWithText("近 7 天待复习词卡预测").assertIsDisplayed()
        compose.onNodeWithTag("review-analytics-list").performScrollToNode(hasText("分享备考周报"))
        compose.onNodeWithText("分享备考周报").assertIsDisplayed()
        capture("review-analytics")
        compose.onNodeWithText("我的").performClick()
        capture("settings-grouped")
        compose.onNodeWithText("每日研习提醒").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("主题与深色模式").performScrollTo().performClick()
        compose.onNodeWithText("排版实时预览 · Verba Folio").assertIsDisplayed()
        compose.onNodeWithText("← 返回").performClick()
    }
    @Test fun sprintGradesWithoutRevealingHistory() {
        openPart("cloze")
        compose.onNodeWithText("B 站视频讲解").assertDoesNotExist()
        compose.onNodeWithTag("option-26-A").performClick()
        compose.onNodeWithText("判分").performClick()
        compose.onNodeWithText("确认提交").performClick()
        compose.waitUntil(12000) { model.graded.value.contains("cloze") && Review.mistakes(model.archive.value).isNotEmpty() }
        compose.onNodeWithContentDescription("返回").performClick()
        compose.onNodeWithText("复习").performClick()
        compose.onNodeWithText("智能错题组卷").performClick()
        compose.onNodeWithTag("review-pending-list").performScrollToNode(hasText("开始小测"))
        compose.onNodeWithText("开始小测").performClick()
        compose.waitUntil(12000) { model.drill.value != null }
        compose.onNodeWithText("B 站视频讲解").assertDoesNotExist()
        compose.onNodeWithText("正确答案", substring = true).assertDoesNotExist()
        compose.onNodeWithText("C. ", substring = true).performScrollTo().performClick()
        compose.onNodeWithText("交卷").performClick()
        // The archive can publish before submitDrill resumes on the UI thread.
        compose.waitUntil(12000) {
            model.drill.value?.submitted == true && Review.mistakes(model.archive.value).singleOrNull()?.mastered == true
        }
        compose.onNodeWithText("正确率 100% · 攻克 1 题").assertIsDisplayed()
        compose.onNodeWithText("B 站视频讲解").performScrollTo().performClick()
        compose.onNodeWithText("去 B 站搜索").assertExists()
    }

    @Test fun todayResumesExistingDraftAndReturnsWithoutDuplicatingIt() {
        val row = buildJsonObject {
            put("paper_key", "custom"); put("uid", "essay-1"); put("exam", model.exam.value)
            put("type", "writing"); put("customPrompt", "A day at school")
            put("draft", "Monday morning"); put("updated_at", 100)
        }
        compose.runOnIdle { model.saveStudio(row) }
        compose.waitUntil(15000) { compose.onAllNodesWithText("继续写译").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("resume-study").performScrollTo().performClick()
        compose.waitUntil(15000) { compose.onAllNodesWithTag("studio-draft").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("studio-draft").performScrollTo().assertTextContains("Monday morning")
        compose.onNodeWithTag("studio-draft").performTextReplacement("Monday morning in class.")
        compose.onNodeWithText("← 今日").performScrollTo().performClick()
        compose.onNodeWithTag("resume-study").assertExists()
        compose.waitUntil(15000) {
            model.archive.value.obj("web_records").rows("compositions").singleOrNull()?.str("draft") == "Monday morning in class."
        }
    }

    @Test fun writingKeepsExplicitRangeWhenReturning() {
        compose.onNodeWithText("真题").performClick()
        compose.onNodeWithText("写译专项").performClick()
        compose.waitUntil(15000) { compose.onAllNodesWithTag("studio-task-0").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("六级 ▾").performClick()
        compose.onNodeWithText("四级").performClick()
        compose.onNodeWithTag("studio-task-0").assertTextContains("四级", substring = true).performClick()
        compose.onNodeWithText("← 写译专项").performClick()
        compose.onNodeWithText("四级 ▾").assertIsDisplayed().performClick()
        compose.onNodeWithText("全部考试").performClick()
        compose.onNodeWithText("← 真题").performClick()
        compose.onNodeWithText("写译专项").performClick()
        compose.onNodeWithText("全部考试 ▾").assertIsDisplayed()
    }

    @Test fun phoneStudio() = studio(false)
    @Test @Config(qualifiers = "zh-rCN-w1280dp-h800dp-land-mdpi")
    fun tabletStudio() = studio(true)

    @Test @Config(qualifiers = "zh-rCN-w360dp-h740dp-port-xhdpi")
    fun lowSpaceRecheckedBeforeEnqueueKeepsSelectionAndCheckpoint() {
        val directory = compose.activity.application.filesDir
        val bankPart = File(model.assets.bankFile.path + ".part").also { it.writeBytes(ByteArray(2048)) }
        val blocks = 1024 * 1024 / ShadowStatFs.BLOCK_SIZE
        try {
            ShadowStatFs.registerStats(directory, 4096 * blocks, 2048 * blocks, 2048 * blocks)
            compose.onNodeWithText("真题").performClick()
            compose.onNodeWithTag("catalog-tools").performClick()
            compose.onNodeWithText("离线管理").performClick()
            compose.waitUntil(15000) { model.library.freeBytes.value == 2048L * 1024 * 1024 }
            compose.onNodeWithText("本机可用 2.0 GiB").assertIsDisplayed()
            compose.onNodeWithText("共需空间 178.4 MiB", substring = true).assertIsDisplayed()
            compose.onNodeWithText("听力").performClick()
            compose.onNodeWithText("全选").performClick()
            val count = model.library.resources.value.count { it.id.endsWith(".m4a") && !it.ready }
            val action = "下载 $count 项"
            compose.onNodeWithText(action).assertIsDisplayed()
            // Capacity changed after the preview. Re-read it on tap before requesting permissions or work.
            ShadowStatFs.registerStats(directory, 4096 * blocks, blocks, blocks)
            compose.onNodeWithText(action).performClick()
            compose.waitUntil(15000) { model.library.freeBytes.value == 1024L * 1024 }
            compose.onNodeWithText("本机可用 1.0 MiB").assertIsDisplayed()
            compose.onNodeWithText("取消选择").assertIsDisplayed()
            compose.onNodeWithText(action).assertExists()
            compose.onNodeWithText("空间不足，还差约", substring = true).assertExists()
            capture("offline-space-warning")
            Assert.assertFalse(model.prefs.getBoolean("asked-transfer-notifications", false))
            Assert.assertTrue(model.library.transfers.value.isEmpty())
            Assert.assertEquals(2048L, bankPart.length())
            ShadowStatFs.registerStats(directory, 4096 * blocks, 2048 * blocks, 2048 * blocks)
            compose.onNodeWithText("刷新空间").performClick()
            compose.waitUntil(15000) { model.library.freeBytes.value == 2048L * 1024 * 1024 }
            compose.onNodeWithText("本机可用 2.0 GiB").assertIsDisplayed()
            compose.onNodeWithText(action).assertExists()
        } finally {
            ShadowStatFs.unregisterStats(directory)
        }
    }

    private fun queued(id: String): List<WorkInfo> {
        val manager = WorkManager.getInstance(compose.activity.application)
        return manager.getWorkInfosForUniqueWork("offline-$id").get(5, java.util.concurrent.TimeUnit.SECONDS)
    }

    @Test fun offlineQueueKeepsOneConstrainedRequestForUnknownSize() {
        val queue = OfflineQueue(compose.activity.application)
        val row = Resource("unlisted.m4a", "未知大小", 0)
        try {
            queue.enqueue(row, wifi = true)
            val initial = queued(row.id).single()
            Assert.assertEquals(NetworkType.UNMETERED, initial.constraints.requiredNetworkType)
            Assert.assertEquals(WorkInfo.State.ENQUEUED, initial.state)
            queue.enqueue(row, wifi = false)
            val duplicate = queued(row.id).single()
            Assert.assertEquals(initial.id, duplicate.id)
            Assert.assertEquals(NetworkType.UNMETERED, duplicate.constraints.requiredNetworkType)
        } finally { queue.pause(row.id) }
    }

    @Test fun offlineQueueRescansOnRetryAndInstallsOnceAtZeroFreeBytes() {
        val sample = File("../.tooling/cet4-2025-12-set1.m4a")
        Assume.assumeTrue(sample.isFile)
        val directory = compose.activity.application.filesDir
        val track = model.assets.manifest.tracks.values.single { it.filename == sample.name }
        val target = model.assets.audioFile(track)
        val part = File(target.path + ".part")
        val restart = File(target.path + ".restart")
        val key = track.filename
        val library = model.library
        fun submit() = runBlocking { library.download(setOf(key), wifi = true) }
        try {
            part.writeBytes(sample.inputStream().use { it.readNBytes(4096) })
            ShadowStatFs.registerStats(directory, 2048, 0, 0)
            Assert.assertEquals(4096L, model.assets.audioResource(track, "测试").partial)
            compose.onNodeWithText("真题").performClick()
            compose.onNodeWithTag("catalog-tools").performClick()
            compose.onNodeWithText("离线管理").performClick()
            compose.onNodeWithText("听力").performClick()
            compose.waitUntil(15000) {
                Shadows.shadowOf(android.os.Looper.getMainLooper()).idle()
                library.resources.value.any { it.id == key && it.partial == 4096L }
            }
            Assert.assertFalse(submit())
            Assert.assertTrue(queued(key).isEmpty())
            Assert.assertEquals(4096L, part.length())

            // Simulate a completed temporary file found after the preview. No explicit rescan or network.
            sample.copyTo(restart)
            Assert.assertTrue(submit())
            compose.waitUntil(15000) {
                Shadows.shadowOf(android.os.Looper.getMainLooper()).idle()
                library.transfers.value[key]?.state?.isFinished == true
            }
            val job = queued(key).single()
            Assert.assertEquals(NetworkType.NOT_REQUIRED, job.constraints.requiredNetworkType)
            Assert.assertTrue("local" in job.tags)
            Assert.assertEquals(WorkInfo.State.SUCCEEDED, job.state)
            Assert.assertEquals(target, model.assets.verifiedAudio(track))
            Assert.assertFalse(restart.exists())
            Assert.assertFalse(part.exists())
            Assert.assertFalse(submit())
            Assert.assertEquals(job.id, queued(key).single().id)
        } finally { ShadowStatFs.unregisterStats(directory) }
    }

    @Test fun browseAndManageWithoutTheBank() {
        capture("today")
        compose.onNodeWithText("真题").performClick()
        compose.waitUntil(15000) { model.papers.value.isNotEmpty() }
        compose.onNodeWithText("真题文库").assertIsDisplayed()
        capture("catalog")
        compose.onNodeWithTag("catalog-tools").performClick()
        compose.onNodeWithText("离线管理").performClick()
        compose.waitUntil(15000) { model.library.resources.value.isNotEmpty() }
        compose.onNodeWithText("全部真题与题图").assertIsDisplayed()
        capture("offline")
        compose.onNodeWithText("听力").performClick()
        compose.onNodeWithText("全选").performClick()
        Assert.assertEquals(76, model.library.resources.value.count { it.id.endsWith(".m4a") })
        val pending = model.library.resources.value.count { it.id.endsWith(".m4a") && !it.ready }
        capture("bulk-listening")
        Assert.assertTrue(pending >= 75)
        compose.onNodeWithText("下载 $pending 项", substring = true).assertExists().assertIsDisplayed()
        compose.onNodeWithText("词书").performClick()
        compose.onNodeWithText("全选").performClick()
        capture("bulk-dictionaries")
        compose.onNodeWithText("下载 12 项", substring = true).assertExists().assertIsDisplayed()
    }

    private fun openPart(id: String = "cloze", number: Int = 26) {
        val key = "cet4-2025-12-1"
        val source = File("../.tooling/fixtures/content/papers/$key.json")
        Assume.assumeTrue(source.isFile)
        val file = File(model.getApplication<android.app.Application>().filesDir, "papers-sections-1/$key.json")
        file.parentFile!!.mkdirs()
        source.copyTo(file, overwrite = true)
        compose.runOnIdle { model.open(checkNotNull(model.repository.header(key)), "$key:$id:$number") }
        compose.waitUntil(15000) { model.paper.value != null || model.failedPaper.value != null }
        compose.waitForIdle()
        Assert.assertEquals(id, model.part.value)
    }

    @Test fun offlineWritingImageCanBeMagnifiedAndDismissed() {
        val key = "1998-kaoyan-historical"
        val image = "d53f27f88fc028ce0fb938207b8596cd92cc931d260940b5fdc222e67529bf50.jpg"
        val base = File("../.tooling/fixtures/content")
        Assume.assumeTrue(File(base, "papers/$key.json").isFile)
        val cache = File(model.getApplication<android.app.Application>().filesDir, "papers-sections-1")
        cache.mkdirs()
        File(base, "papers/$key.json").copyTo(File(cache, "$key.json"), overwrite = true)
        File(base, "images/$image").copyTo(File(cache, image), overwrite = true)
        compose.runOnIdle { model.open(checkNotNull(model.repository.header(key)), "$key:writing:36") }
        compose.waitUntil(15000) { model.paper.value != null }
        compose.waitUntil(15000) { compose.onAllNodesWithContentDescription("真题附图").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithContentDescription("真题附图").performScrollTo().performClick()
        compose.onNodeWithText("放大").performClick()
        compose.onNodeWithText("还原").assertIsDisplayed()
        compose.onNodeWithContentDescription("放大的真题附图").assertIsDisplayed()
        capture("question-image", sheet = true)
        compose.onNodeWithText("关闭").performClick()
        compose.onNodeWithTag("draft").performScrollTo().assertIsDisplayed()
    }

    @Test fun todayReturnsToSwipedQuestionWithSavedAnswers() {
        openPart()
        compose.onNodeWithTag("option-26-A").performClick()
        compose.onNodeWithTag("questions").performTouchInput { swipeLeft() }
        compose.waitUntil(10000) { model.studyPoint.value?.number == 27 }
        compose.runOnIdle { model.closePaper(); model.page.value = Destination.Today }
        compose.onNodeWithText("上次做到第 27 题").assertExists()
        compose.onNodeWithTag("resume-study").performScrollTo().performClick()
        compose.waitUntil(15000) { model.paper.value != null }
        compose.onNodeWithText("第 27 题").assertIsDisplayed()
        compose.onNodeWithTag("option-27-A").assertIsNotEnabled().assertTextContains("· 26", substring = true)
    }

    @Test @Config(qualifiers = "zh-rCN-w360dp-h740dp-port-xhdpi")
    fun shortPhoneCanReachLastChoice() = lastChoiceAcrossLayouts()

    @Test fun phoneCanReachLastChoice() = lastChoiceAcrossLayouts()

    private fun lastChoiceAcrossLayouts() {
        openPart()
        compose.onNodeWithText("共 15 项 · 上拉横条展开答题").assertIsDisplayed()
        compose.onNodeWithText("展开答题").performClick()
        compose.waitForIdle()
        val last = compose.onNodeWithTag("option-26-O")
        last.performScrollTo().assertIsDisplayed().performClick()
        compose.onNodeWithTag("sheet-collapsed").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("sheet-half").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("第 26 题").assertIsDisplayed()
        last.performScrollTo().assertIsSelected()
        compose.onNodeWithContentDescription("下一题").performClick()
        compose.onNodeWithTag("option-27-O").performScrollTo().assertIsNotEnabled().assertTextContains("· 26", substring = true)
    }

    @Test fun phoneReadingDragSwipeAndRedo() {
        openPart()
        compose.onNodeWithText("第 26 题").assertIsDisplayed()
        val pager = compose.onNodeWithTag("questions")
        val first = compose.onNodeWithTag("option-26-A")
        val second = compose.onNodeWithTag("option-26-B")
        Assert.assertEquals(first.fetchSemanticsNode().boundsInRoot.top, second.fetchSemanticsNode().boundsInRoot.top, 2f)
        first.performClick()
        compose.onNodeWithText("选词填空  1/10").assertIsDisplayed()
        capture("reading")
        pager.performTouchInput { swipeLeft() }
        compose.onNodeWithText("第 27 题").assertIsDisplayed()
        compose.onNodeWithTag("option-27-A").assertIsNotEnabled().assertTextContains("· 26", substring = true)
        val height = pager.fetchSemanticsNode().boundsInRoot.height
        compose.onNodeWithTag("handle").performTouchInput { swipe(center, center - Offset(0f, 280f)) }
        compose.waitForIdle()
        Assert.assertTrue(pager.fetchSemanticsNode().boundsInRoot.height > height)
        capture("answer-card")
        compose.onNodeWithTag("sheet-collapsed").performClick()
        compose.waitForIdle()
        Assert.assertTrue(pager.fetchSemanticsNode().boundsInRoot.height < height)
        compose.onNodeWithTag("sheet-half").performClick()
        compose.waitForIdle()
        compose.onNodeWithContentDescription("收藏本题").performClick()
        compose.onNodeWithText("判分").performClick()
        compose.onNodeWithText("确认提交").performClick()
        compose.waitUntil(12000) { model.graded.value.contains("cloze") && Review.mistakes(model.archive.value).isNotEmpty() }
        compose.onNodeWithContentDescription("返回").performClick()
        compose.onNodeWithText("复习").performClick()
        compose.onNodeWithText("重做").assertIsDisplayed()
        compose.onNodeWithText("B 站视频讲解").assertDoesNotExist()
        compose.onNodeWithText("讲解与错因").performScrollTo().performClick()
        compose.onNodeWithText("B 站视频讲解").assertExists()
        compose.onNodeWithText("收起讲解与错因").performClick()
        capture("review")
        compose.onNodeWithText("重做").performClick()
        compose.waitUntil(12000) { model.paper.value != null }
        compose.onNodeWithText("错题重做").assertIsDisplayed()
        compose.onNodeWithText("B 站视频讲解").assertDoesNotExist()
        compose.onNodeWithText("正确答案", substring = true).assertDoesNotExist()
        compose.onNodeWithTag("option-26-C").performClick()
        compose.waitUntil(12000) { Review.mistakes(model.archive.value).singleOrNull()?.mastered == true }
        Assert.assertEquals("A", model.draftChoices.value.values.single())
        compose.onNodeWithContentDescription("返回").performClick()
        compose.onNodeWithText("收藏夹").performClick()
        compose.onNodeWithText("打开原题").performClick()
        compose.waitUntil(12000) { model.paper.value != null }
        compose.onNodeWithText("第 27 题").assertIsDisplayed()
    }

    @Test fun writingPersistsWhenSwitchingAndReopening() {
        openPart("writing", 1)
        val field = compose.onNodeWithTag("draft")
        field.performScrollTo().performTextInput("I enjoyed reading.")
        compose.waitUntil(12000) { model.archive.value.obj("web_records").rows("compositions").isNotEmpty() }
        capture("writing")
        compose.onNodeWithText("选词填空", substring = true).performClick()
        compose.onNodeWithTag("option-26-B").performClick()
        compose.runOnIdle { model.choosePart("writing") }
        compose.onNodeWithTag("draft").assertTextContains("I enjoyed reading.")
        compose.onNodeWithContentDescription("返回").performClick()
        compose.runOnIdle { model.resumePaper() }
        compose.waitUntil(12000) { model.paper.value != null }
        compose.onNodeWithTag("draft").assertTextContains("I enjoyed reading.")
        Assert.assertEquals("B", model.draftChoices.value.values.single())
    }

    @Test @Config(qualifiers = "zh-rCN-w1280dp-h800dp-land-mdpi")
    fun tabletSplitScreen() {
        compose.runOnIdle { model.appearance("moss", "dark") }
        openPart("cloze", 34)
        compose.onNodeWithText("第 34 题").assertIsDisplayed()
        compose.onNodeWithTag("handle").assertDoesNotExist()
        val pager = compose.onNodeWithTag("questions")
        Assert.assertTrue(pager.fetchSemanticsNode().boundsInRoot.left > 450f)
        capture("tablet-reading")
        pager.performTouchInput { swipeLeft() }
        compose.onNodeWithText("第 35 题").assertIsDisplayed()
        compose.runOnIdle { model.choosePart("matching") }
        compose.onNodeWithText("第 36 题").assertIsDisplayed()
        capture("tablet-matching")
    }

    @Test @Config(qualifiers = "zh-rCN-w360dp-h740dp-port-xhdpi")
    fun smallScreenWordsAndSpelling() {
        compose.onNodeWithText("背词").performClick()
        compose.waitUntil(12000) { model.bookWords.value.isNotEmpty() }
        compose.onNodeWithTag("vocab-immersive").performClick()
        compose.onNodeWithText("复习").assertDoesNotExist()
        capture("vocabulary-immersive")
        compose.onNodeWithTag("vocab-exit-immersive").performClick()
        compose.onNodeWithText("复习").assertExists()
        compose.onNodeWithText("显示释义").performClick()
        capture("vocabulary")
        compose.onNodeWithText("记得").performClick()
        compose.waitUntil(12000) { !model.reviewing.value }
        compose.onNodeWithText("下一词").performClick()
        compose.onNodeWithText("拼写").performClick()
        compose.onNode(hasSetTextAction()).performTextInput("advnce")
        compose.onNodeWithText("核对拼写").performClick()
        compose.waitUntil(12000) { Vocabulary.mistakes(model.archive.value.obj("snapshot")).size == 1 }
        compose.onNodeWithText("正确拼写 · advance").assertIsDisplayed()
        capture("spelling")
        compose.onNodeWithText("错词 1").performClick()
        compose.waitUntil(12000) { compose.onAllNodesWithText("显示释义").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("显示释义").performClick()
        compose.onNodeWithText("记得").performClick()
        compose.waitUntil(12000) { Vocabulary.mistakes(model.archive.value.obj("snapshot")).isEmpty() }
    }

    @Test @Config(qualifiers = "zh-rCN-w412dp-h915dp-port-xhdpi")
    fun listeningLayoutAndSeekControls() {
        val app = RuntimeEnvironment.getApplication()
        val service = Robolectric.buildService(ListeningService::class.java).create()
        val component = ComponentName(app, ListeningService::class.java)
        val intent = Intent("androidx.media3.session.MediaSessionService").setComponent(component)
        Shadows.shadowOf(app).setComponentNameAndServiceForBindService(component, service.get().onBind(intent))
        val audio = File("../.tooling/cet4-2025-12-set1.m4a")
        if (audio.isFile) {
            val track = model.assets.manifest.tracks.values.single { it.filename == audio.name }
            audio.copyTo(model.assets.audioFile(track), overwrite = true)
        }
        try {
            openPart("listening", 1)
            compose.waitUntil(15000) { model.track.value != null }
            compose.onNodeWithText("精听").assertIsDisplayed()
            if (audio.isFile) {
                compose.waitUntil(15000) { model.player.state.value.ready }
                Assert.assertEquals(1369025L.toDouble(), model.player.state.value.duration.toDouble(), 500.0)
                compose.onNodeWithText("已离线").assertExists()
            }
            capture("listening")
            compose.onNodeWithText("精听").performClick()
            compose.onNodeWithText("1.25×").performClick()
            Assert.assertEquals(1.25f, model.player.state.value.speed)
            capture("precision", sheet = true)
            if (audio.isFile) {
                compose.runOnIdle { model.player.seek(42000) }
                compose.waitUntil(8000) { model.player.state.value.position in 41500..42500 }
                compose.onNodeWithText("设 A").performClick()
                compose.onNodeWithText("+3 秒").performClick()
                compose.waitUntil(8000) { model.player.state.value.position >= 44500 && model.player.state.value.ready }
                compose.onNodeWithText("设 B").performClick()
                Assert.assertTrue(model.player.state.value.b - model.player.state.value.a in 2500..3500)
                compose.onNodeWithText("开始跟读").assertIsEnabled()
                compose.onNodeWithText("播放原声").assertIsEnabled()
                compose.onNodeWithText("清除复读").performClick()
                Assert.assertEquals(-1L, model.player.state.value.b)
            }
            compose.onNodeWithText("逐句听写").performClick()
            compose.onNodeWithText("查看原句").performScrollTo().performClick()
            compose.onNodeWithText("收起原句").assertIsDisplayed()
            capture("dictation", sheet = true)
            compose.onNodeWithText("下一句").performClick()
            compose.onNodeWithText("第 2 /", substring = true).assertExists()
        } finally {
            compose.runOnIdle { model.player.close() }
            service.destroy()
        }
    }

    @Test @Config(qualifiers = "zh-rCN-w600dp-h900dp-port-mdpi")
    fun mediumScreen() {
        compose.onNodeWithText("真题").performClick()
        compose.onNodeWithText("真题文库").assertIsDisplayed()
        capture("medium-catalog")
        openPart("matching", 36)
        compose.onNodeWithTag("handle").assertIsDisplayed()
        capture("medium-matching")
    }

    @Test fun spotlightTourStepsThroughFeaturesAndPersists() {
        compose.onNodeWithText("开始练习").assertExists()
        compose.onNodeWithContentDescription("使用指引").assertIsDisplayed()
        compose.onNodeWithTag("open-tour").performClick()
        compose.onNodeWithTag("tour-card").assertIsDisplayed()
        compose.onNodeWithText("第 1 / 6 步").assertIsDisplayed()
        capture("spotlight-tour-step1")
        for (step in 2..6) {
            compose.onNodeWithTag("tour-next").performClick()
            compose.onNodeWithText("第 $step / 6 步").assertIsDisplayed()
        }
        capture("spotlight-tour-step6")
        compose.onNodeWithTag("tour-next").performClick()
        compose.onNodeWithTag("tour-card").assertDoesNotExist()
        Assert.assertFalse(model.tourOpen.value)
        Assert.assertEquals(1, model.prefs.getInt("tour-version", 0))
    }

    @Test @Config(qualifiers = "zh-rCN-w360dp-h640dp-port-xhdpi")
    fun catalogFiltersFitSmallScreensAndCanBeReset() {
        compose.onNodeWithText("真题").performClick()
        compose.waitUntil(10000) { model.papers.value.isNotEmpty() }
        val year = model.papers.value.first().title.take(4)
        compose.onNodeWithText("各年份").assertDoesNotExist()
        compose.onNodeWithTag("catalog-filter").performClick()
        compose.onNode(hasText("未开始") and isSelectable()).performClick()
        compose.onNode(hasText(year) and isSelectable()).performScrollTo().performClick()
        compose.onNodeWithText("应用筛选").performClick()
        compose.onNodeWithTag("catalog-filter").assertTextContains("$year · 未开始").performClick()
        compose.onNodeWithText("重置").performClick()
        compose.onNodeWithText("应用筛选").performClick()
        compose.onNodeWithTag("catalog-filter").assertTextContains("筛选")
    }

    @Test fun pluginCenterListsOfficialCatalogAndOpensGuide() {
        compose.onNodeWithText("我的").performClick()
        compose.onNodeWithTag("open-plugins-center").performScrollTo().performClick()
        compose.onNodeWithText("插件中心").assertIsDisplayed()
        compose.onNodeWithText("18").assertExists()
        compose.onNodeWithTag("plugins-center-list").performScrollToNode(hasText("阅读同义替换雷达"))
        compose.onNodeWithText("阅读同义替换雷达").assertIsDisplayed()
        capture("plugins-center")
        compose.onNodeWithText("← 返回").performClick()
        Assert.assertFalse(model.pluginCenterOpen.value)
    }
}
