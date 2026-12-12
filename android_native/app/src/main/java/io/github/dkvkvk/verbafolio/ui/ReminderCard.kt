package io.github.dkvkvk.verbafolio.ui

import android.Manifest
import android.app.TimePickerDialog
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import io.github.dkvkvk.verbafolio.data.ReminderWorker

@Composable
internal fun ReminderCard(model: FolioModel) {
    val context = LocalContext.current
    var minute by remember { mutableIntStateOf(model.prefs.getInt("reminder-time", 1260)) }
    var enabled by remember { mutableStateOf(model.prefs.getBoolean("folio-daily", false)) }
    var denied by remember { mutableStateOf(false) }
    fun set(value: Boolean) {
        denied = value && !ReminderWorker.allowed(context)
        enabled = value && !denied
        ReminderWorker.schedule(context, enabled, minute)
    }
    LaunchedEffect(Unit) { if (enabled && !ReminderWorker.allowed(context)) set(true) }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
        set(it)
        if (!it) denied = true
    }
    StudyCard {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("每日研习提醒", Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
            Switch(enabled, {
                if (it && Build.VERSION.SDK_INT >= 33 && !ReminderWorker.allowed(context))
                    permission.launch(Manifest.permission.POST_NOTIFICATIONS)
                else set(it)
            })
        }
        TextButton({
            TimePickerDialog(context, { _, h, m -> minute = h * 60 + m; set(enabled) }, minute / 60, minute % 60, true).show()
        }) { Text("提醒时间  %02d:%02d".format(minute / 60, minute % 60)) }
        Text(if (denied) "通知未获授权，提醒已关闭。请在系统设置中允许通知。"
            else "词卡达标、完成练习或写译后，当天静默。省电模式下可能延迟。", style = MaterialTheme.typography.bodySmall)
    }
}
