package io.github.dkvkvk.verbafolio

import androidx.compose.material3.MaterialTheme
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import io.github.dkvkvk.verbafolio.data.LoginDevice
import io.github.dkvkvk.verbafolio.ui.LoginDeviceList
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "zh-rCN-w360dp-h640dp-port-xhdpi")
class DeviceListTest {
    @get:Rule val compose = createComposeRule()

    @Test fun onlyOtherLoginOffersConfirmedSignOut() {
        val current = LoginDevice("a".repeat(32), "手机", 100, true)
        val remote = LoginDevice("b".repeat(32), "平板", 200, false)
        var result: LoginDevice? = null
        compose.setContent {
            MaterialTheme {
                androidx.compose.foundation.layout.Column {
                    LoginDeviceList(listOf(current, remote), true) { result = it }
                }
            }
        }
        compose.onNodeWithText("手机 · 当前设备").assertIsDisplayed()
        compose.onAllNodesWithText("退出").assertCountEquals(1)
        compose.onNodeWithText("退出").performClick()
        compose.onNodeWithText("取消").performClick()
        compose.runOnIdle { assertNull(result) }
        compose.onNodeWithText("退出").performClick()
        compose.onNodeWithText("退出该设备").performClick()
        compose.runOnIdle { assertEquals(remote, result) }
    }
}
