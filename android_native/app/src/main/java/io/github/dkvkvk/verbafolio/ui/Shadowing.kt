package io.github.dkvkvk.verbafolio.ui

import android.Manifest
import android.content.pm.PackageManager
import android.media.MediaPlayer
import android.media.MediaRecorder
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.dkvkvk.verbafolio.data.ListeningSession
import java.io.File

@Composable
internal fun Shadowing(player: ListeningSession) {
    val context = LocalContext.current
    val state by player.state.collectAsStateWithLifecycle()
    var file by remember { mutableStateOf<File?>(null) }
    var recorder by remember { mutableStateOf<MediaRecorder?>(null) }
    var replay by remember { mutableStateOf<MediaPlayer?>(null) }
    var message by remember { mutableStateOf("") }
    var segment by remember { mutableStateOf<Pair<Long, Long>?>(null) }
    val valid = state.a >= 0 && state.b > state.a && state.ready
    fun stopPlayback() {
        player.cancelExcerpt()
        replay?.release()
        replay = null
    }
    fun stop() {
        val current = recorder ?: return
        recorder = null
        try {
            current.stop()
            message = "已录好，退出精听时删除。"
        } catch (_: RuntimeException) {
            file?.delete()
            file = null
            message = "录音太短或麦克风不可用，请重试。"
        } finally { current.release() }
    }
    fun clean() {
        stopPlayback()
        stop()
        file?.delete()
        file = null
        segment = null
    }
    DisposableEffect(player) { onDispose { clean() } }
    LifecycleEventEffect(Lifecycle.Event.ON_STOP) { clean(); message = "" }
    fun record() {
        if (!valid || recorder != null) return
        clean()
        player.pause()
        try {
            val directory = File(context.cacheDir, "shadowing").apply { mkdirs() }
            val output = File.createTempFile("shadow-", ".m4a", directory)
            file = output
            segment = state.a to state.b
            @Suppress("DEPRECATION")
            val mic = if (Build.VERSION.SDK_INT >= 31) MediaRecorder(context) else MediaRecorder()
            recorder = mic
            mic.setAudioSource(MediaRecorder.AudioSource.MIC)
            mic.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            mic.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            mic.setOutputFile(output.absolutePath)
            mic.setMaxDuration(180000)
            mic.setOnErrorListener { source, _, _ ->
                if (source === recorder) { clean(); message = "录音已中断，请重新尝试。" }
            }
            mic.setOnInfoListener { source, what, _ ->
                if (source === recorder && what == MediaRecorder.MEDIA_RECORDER_INFO_MAX_DURATION_REACHED) stop()
            }
            mic.prepare()
            mic.start()
            message = "正在跟读，最长 3 分钟。"
        } catch (_: Exception) {
            recorder?.release()
            recorder = null
            clean()
            message = "无法使用麦克风，请检查权限或其他录音应用。"
        }
    }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
        if (it) record() else message = "未允许麦克风，仍可播放原声。"
    }
    fun playMine() {
        val source = file ?: return
        stopPlayback()
        player.pause()
        try {
            val audio = MediaPlayer()
            replay = audio
            audio.setDataSource(source.absolutePath)
            audio.setOnCompletionListener { if (replay === it) stopPlayback() }
            audio.setOnErrorListener { p, _, _ ->
                if (replay === p) { stopPlayback(); message = "录音回放失败，请重新录制。" }
                true
            }
            audio.prepare()
            audio.start()
        } catch (_: Exception) { stopPlayback(); message = "录音回放失败，请重新录制。" }
    }
    recorder?.let { mic ->
        var level by remember(mic) { mutableFloatStateOf(-1f) }
        LaunchedEffect(mic) {
            while (mic === recorder) {
                level = runCatching { mic.maxAmplitude.coerceIn(0, 32767) / 32767f }.getOrDefault(-1f)
                if (level < 0) break
                kotlinx.coroutines.delay(80)
            }
        }
        if (level >= 0) {
            Text("麦克风输入", style = MaterialTheme.typography.labelSmall)
            LinearProgressIndicator(progress = { level })
        }
    }
    Text("跟读对比 · 用 A–B 圈定当前句", style = MaterialTheme.typography.titleMedium)
    Row {
        TextButton({
            if (recorder != null) stop()
            else if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) record()
            else permission.launch(Manifest.permission.RECORD_AUDIO)
        }, enabled = valid || recorder != null) { Text(if (recorder != null) "停止录音" else "开始跟读") }
        TextButton({ stopPlayback(); player.excerpt(state.a, state.b) {} }, enabled = valid && recorder == null) { Text("播放原声") }
    }
    if (file != null && recorder == null) Row {
        TextButton({ playMine() }) { Text("回放我的跟读") }
        TextButton({
            stopPlayback()
            segment?.let { (a, b) -> player.excerpt(a, b) { playMine() } }
        }, enabled = state.ready) { Text("原声 → 跟读") }
    }
    if (message.isNotEmpty()) Text(message, style = MaterialTheme.typography.bodySmall)
}
