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
            compose.onNodeWithText("用户名").performScrollTo().assertIsDisplayed()
            compose.onNodeWithText("登录密码").performScrollTo().assertIsDisplayed()
            compose.onNodeWithText("服务地址").assertDoesNotExist()
        } finally { store.close() }
    }

    @Test fun nativeRegistrationAndPairingAreReachable() {
        val store = LearningStore(app)
        try {
            compose.setContent {
                val scope = rememberCoroutineScope()
                val session = remember { CloudSession(app, scope, store, MutableStateFlow(0L)) { true } }
                MaterialTheme { VerbaCloudCard(session, true) }
            }
            compose.onNodeWithText("登录 / 注册").performClick()
            compose.onNodeWithText("用户名").performScrollTo().assertIsDisplayed()
            compose.onNodeWithText("登录密码").performScrollTo().assertIsDisplayed()
            compose.onNodeWithText("服务地址").assertDoesNotExist()
            compose.onNodeWithText("设备名称").assertDoesNotExist()
            compose.onNodeWithText("登录").performScrollTo().assertIsNotEnabled()
            compose.onNodeWithText("高级设置").performScrollTo().performClick()
            compose.onNodeWithText("https://red2blue.xyz").performScrollTo().assertIsDisplayed()
            compose.onNodeWithText("Android 手机").performScrollTo().assertIsDisplayed()
            compose.onNodeWithText("收起高级设置").performScrollTo().performClick()
            compose.onNodeWithText("https://red2blue.xyz").assertDoesNotExist()
            compose.onNodeWithText("注册 / 重设").performScrollTo().performClick()
            compose.onNodeWithText("确认登录密码").performScrollTo().assertIsDisplayed()
            compose.onNodeWithText("注册或重设密码").performScrollTo().assertIsNotEnabled()
            compose.onNodeWithText("服务地址").assertDoesNotExist()
            compose.onNodeWithText("设备配对").performScrollTo().performClick()
            compose.onNodeWithText("配对、邀请或恢复码").performScrollTo().assertIsDisplayed()
            compose.onNodeWithText("连接设备").performScrollTo().assertIsNotEnabled()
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
