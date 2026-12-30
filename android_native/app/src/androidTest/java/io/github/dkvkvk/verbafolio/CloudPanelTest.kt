package io.github.dkvkvk.verbafolio

import android.app.Application
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.remember
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.github.dkvkvk.verbafolio.data.DeviceVault
import io.github.dkvkvk.verbafolio.data.LearningStore
import io.github.dkvkvk.verbafolio.ui.CloudSession
import io.github.dkvkvk.verbafolio.ui.CloudView
import io.github.dkvkvk.verbafolio.ui.VerbaCloudCard
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class CloudPanelTest {
    @get:Rule val compose = createComposeRule()
    private val app get() = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Application

    @Test fun homeLoginOpensAccountSheetDirectly() {
        val store = LearningStore(app)
        try {
            compose.setContent {
                val scope = rememberCoroutineScope()
                val session = remember { CloudSession(app, scope, store, MutableStateFlow(0L)) { true } }
                MaterialTheme { VerbaCloudCard(session, enabled = true, compact = true) }
            }
            compose.onNodeWithTag("home-account").assertTextEquals("登录 / 注册").performClick()
            compose.onNodeWithText("用户名或邮箱").performScrollTo().assertIsDisplayed()
            compose.onNodeWithText("登录密码").performScrollTo().assertIsDisplayed()
            compose.onNodeWithContentDescription("显示登录密码").performScrollTo().performClick()
            compose.onNodeWithContentDescription("隐藏登录密码").performClick()
            compose.onNodeWithText("服务地址").assertDoesNotExist()
        } finally { store.close() }
    }

    @Test fun loginOpensSyncWithoutASecondPassword() {
        val store = LearningStore(app)
        try {
            lateinit var session: CloudSession
            compose.setContent {
                val scope = rememberCoroutineScope()
                session = remember { CloudSession(app, scope, store, MutableStateFlow(0L)) { true } }
                MaterialTheme { VerbaCloudCard(session, enabled = true, compact = true) }
            }
            compose.runOnIdle { session.view.value = CloudView(account = "示例", mode = "account") }
            compose.onNodeWithTag("home-account").performClick()
            compose.onNodeWithText("同步与账号设置").performScrollTo().assertIsDisplayed()
            compose.onNodeWithText("开始同步").assertDoesNotExist()
            compose.onNodeWithText("立即同步").assertDoesNotExist()
            compose.onNodeWithText("确认合并").assertDoesNotExist()
            compose.runOnIdle { session.view.value = CloudView(account = "已登录", resolving = true) }
            compose.onNodeWithText("同步口令", substring = true).assertDoesNotExist()
            compose.onNodeWithText("删除账号").assertDoesNotExist()
            compose.runOnIdle { session.view.value = CloudView(account = "旧账号", mode = "passphrase") }
            compose.onNodeWithText("原同步口令").performScrollTo().assertIsDisplayed()
            compose.onNodeWithText("解锁").performScrollTo().assertIsDisplayed()
            compose.onNodeWithText("首次创建请再次输入").assertDoesNotExist()
        } finally { store.close() }
    }

    @Test fun nativeRegistrationAndResetUseSeparateCodes() {
        val store = LearningStore(app)
        try {
            compose.setContent {
                val scope = rememberCoroutineScope()
                val session = remember {
                    CloudSession(app, scope, store, MutableStateFlow(0L)) { true }.apply { registrationEmail.value = true }
                }
                MaterialTheme { VerbaCloudCard(session, true) }
            }
            compose.onNodeWithText("登录 / 注册").performClick()
            compose.onNodeWithText("用户名或邮箱").performScrollTo().assertIsDisplayed()
            compose.onNodeWithText("登录密码").performScrollTo().assertIsDisplayed()
            compose.onNodeWithText("服务地址").assertDoesNotExist()
            compose.onNodeWithText("设备名称").assertDoesNotExist()
            compose.onNodeWithText("登录").performScrollTo().assertIsNotEnabled()
            compose.onNodeWithText("高级设置").assertDoesNotExist()
            compose.onNodeWithText("设备配对").assertDoesNotExist()
            compose.onNodeWithText("邀请码").assertDoesNotExist()
            compose.onNodeWithText("注册").performScrollTo().performClick()
            compose.onNodeWithText("邀请码").performScrollTo().assertIsDisplayed()
            compose.onNodeWithText("恢复码").assertDoesNotExist()
            compose.onNodeWithText("创建账号").performScrollTo().assertIsNotEnabled()
            compose.onNodeWithText("用户名").performScrollTo().performTextInput("tester")
            compose.onNodeWithText("邀请码").performScrollTo().performTextInput("invite-example")
            compose.onNodeWithText("邮箱").performScrollTo().performTextInput("reader@example.org")
            compose.onNodeWithText("获取验证码").assertIsEnabled()
            compose.onNodeWithText("邮箱验证码").performScrollTo().performTextInput("012345")
            compose.onNodeWithText("确认登录密码").performScrollTo().performTextInput("abc123")
            compose.onNodeWithText("登录密码（6–128 位）").performScrollTo().performTextInput("abc12")
            compose.onNodeWithText("创建账号").assertIsNotEnabled()
            compose.onNodeWithText("登录密码（6–128 位）").performScrollTo().performTextInput("3")
            compose.onNodeWithText("创建账号").assertIsEnabled()
            compose.onNodeWithContentDescription("显示登录密码").performScrollTo().performClick()
            compose.onNodeWithText("忘记密码").performScrollTo().performClick()
            compose.onNodeWithContentDescription("显示新密码").assertExists()
            compose.onNodeWithText("邀请码").assertDoesNotExist()
            compose.onNodeWithText("恢复码").performScrollTo().assertIsDisplayed()
            compose.onNodeWithText("重置密码").performScrollTo().assertIsNotEnabled()
            compose.onNodeWithText("返回登录").performScrollTo().performClick()
            compose.onNodeWithText("恢复码").assertDoesNotExist()
            compose.onNodeWithText("删除账号").assertDoesNotExist()
        } finally { store.close() }
    }

    @Test fun deviceGrantUsesAndroidKeyStore() {
        val alias = "test-" + UUID.randomUUID()
        val vault = DeviceVault(app, alias)
        val nonce = UUID.randomUUID().toString()
        val original = buildJsonObject { put("secret", nonce) }
        try {
            vault.write(original)
            assertFalse(File(app.noBackupFilesDir, "$alias.bin").readBytes().decodeToString().contains(nonce))
            assertEquals(original, DeviceVault(app, alias).read())
        } finally { vault.forget() }
        assertNull(vault.read())
    }
}
