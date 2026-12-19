package io.github.dkvkvk.verbafolio.ui

import android.content.Intent
import androidx.core.net.toUri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.Alignment
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.dkvkvk.verbafolio.data.AppUpdater
import io.github.dkvkvk.verbafolio.data.UpdateUiState
import io.github.dkvkvk.verbafolio.domain.ArchiveHealth
import io.github.dkvkvk.verbafolio.domain.obj
import io.github.dkvkvk.verbafolio.domain.items
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.text.DateFormat
import java.util.Date
import java.time.LocalDate

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun SettingsPage(model: FolioModel) {
    val palette by model.theme.collectAsStateWithLifecycle()
    val scheme by model.mode.collectAsStateWithLifecycle()
    val scale by model.scale.collectAsStateWithLifecycle()
    val goal by model.goal.collectAsStateWithLifecycle()
    val gist by model.gist.collectAsStateWithLifecycle()
    val audioBase by model.audioBase.collectAsStateWithLifecycle()
    val loading by model.loading.collectAsStateWithLifecycle()
    val haptics by model.haptics.collectAsStateWithLifecycle()
    val preview by model.preview.collectAsStateWithLifecycle()
    val updateState by model.updateState.collectAsStateWithLifecycle()
    val context = LocalContext.current
    var passphrase by remember { mutableStateOf("") }
    var cloudPhrase by remember { mutableStateOf("") }
    var token by remember { mutableStateOf("") }
    var cloudMode by rememberSaveable { mutableStateOf("gist") }
    var target by rememberSaveable(cloudMode, gist) { mutableStateOf(if (cloudMode == "gist") gist else "") }
    var username by rememberSaveable { mutableStateOf("") }
    var optionalAudio by rememberSaveable(audioBase) { mutableStateOf(audioBase) }
    var advanced by rememberSaveable { mutableStateOf(false) }
    val export = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/json")) { uri ->
        uri?.let { model.export(it, passphrase) }
    }
    val import = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        uri?.let { model.import(it, passphrase) }
    }
    preview?.let { plan ->
        AlertDialog(onDismissRequest = { model.finishImport(false) }, title = { Text("导入前变更预览") },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(plan.source, style = MaterialTheme.typography.titleSmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    Text("确认后按同步规则合并整份档案。取消后本机记录不变。")
                    plan.changes.forEach { Text(it.summary) }
                    plan.otherChanges.forEach { Text(it.summary) }
                    val sessions = plan.merged.obj("snapshot").obj("study").items("sessions").size
                    if (sessions > 0) Text("桌面练习 · 合并后共 $sessions 次")
                }
            },
            confirmButton = { Button({ model.finishImport(true) }) { Text("确认合并") } },
            dismissButton = { TextButton({ model.finishImport(false) }) { Text("取消") } })
    }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(PageSpace),
        verticalArrangement = Arrangement.spacedBy(13.dp)) {
        Heading("我的", "素笺研习 · " + io.github.dkvkvk.verbafolio.BuildConfig.VERSION_NAME)
        FilledTonalButton({ model.offline.value = true }, Modifier.fillMaxWidth()) { Text("离线管理 · 真题、词书和听力") }
        FilledTonalButton({ model.pluginCenterOpen.value = true }, Modifier.fillMaxWidth().testTag("open-plugins-center")) { Text("插件中心 · 按需安装英语学习扩展") }
        OutlinedButton({ model.openTour() }, Modifier.fillMaxWidth()) { Text("使用指引 · 分步箭头导览") }
        ReminderCard(model)
        StudyCard {
            Text("外观", style = MaterialTheme.typography.titleLarge)
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text("翻卡与判分触觉反馈", Modifier.weight(1f))
                Switch(haptics, model::touchFeedback, Modifier.testTag("touch-feedback"))
            }
            FlowRow(horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                listOf(
                    Triple("indigo", "瓷白靛蓝", Color(0xFF2451C6)),
                    Triple("moss", "晴空碧青", Color(0xFF0B666E)),
                    Triple("paper", "温润暖纸", Color(0xFF1B5E46)),
                ).forEach { (key, label, swatch) ->
                    FilterChip(
                        selected = palette == key,
                        onClick = { model.appearance(palette = key) },
                        label = { Text(label) },
                        leadingIcon = { Box(Modifier.size(10.dp).background(swatch, CircleShape)) },
                    )
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                listOf("system" to "跟随系统", "light" to "浅色", "dark" to "深色").forEach { (key, label) ->
                    FilterChip(scheme == key, { model.appearance(scheme = key) }, { Text(label) })
                }
            }
            Text("阅读字号")
            Row(horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                listOf(.9f to "小", 1f to "标准", 1.2f to "大").forEach { (size, label) ->
                    FilterChip(scale == size, { model.appearance(size = size) }, { Text(label) })
                }
            }
            Text("每日词汇目标")
            FlowRow(horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                listOf(10, 20, 30, 50).forEach { value ->
                    FilterChip(goal == value, { model.goal(value) }, { Text("$value 词") })
                }
            }
        }
        ArchiveCard(model)
        StudyCard {
            Text("文件备份", style = MaterialTheme.typography.titleLarge)
            Text("填写口令可导出加密备份。导入前请输入原口令，预览并确认后才合并。")
            OutlinedTextField(passphrase, { passphrase = it }, label = { Text("备份口令（可选）") },
                visualTransformation = PasswordVisualTransformation(), singleLine = true, modifier = Modifier.fillMaxWidth())
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button({ export.launch("verba-folio-backup-${LocalDate.now()}.json") }) { Text("导出备份") }
                OutlinedButton({ import.launch(arrayOf("application/json", "text/plain", "application/octet-stream")) },
                    enabled = !loading) { Text("导入备份") }
            }
        }
        StudyCard {
            Text("跨端加密同步", style = MaterialTheme.typography.titleLarge)
            Row(horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                FilterChip(cloudMode == "gist", { cloudMode = "gist" }, { Text("GitHub Gist") })
                FilterChip(cloudMode == "webdav", { cloudMode = "webdav" }, { Text("WebDAV") })
            }
            OutlinedTextField(target, { target = it }, label = { Text(if (cloudMode == "gist") "Gist 编号（可留空）" else "WebDAV HTTPS 地址") },
                modifier = Modifier.fillMaxWidth(), singleLine = true)
            if (cloudMode == "webdav") OutlinedTextField(username, { username = it }, label = { Text("用户名") }, singleLine = true)
            OutlinedTextField(token, { token = it }, label = { Text(if (cloudMode == "gist") "GitHub 令牌" else "WebDAV 密码") },
                modifier = Modifier.fillMaxWidth(), visualTransformation = PasswordVisualTransformation(), singleLine = true)
            OutlinedTextField(cloudPhrase, { cloudPhrase = it }, label = { Text("与其他设备相同的同步口令") },
                modifier = Modifier.fillMaxWidth(), visualTransformation = PasswordVisualTransformation(), singleLine = true)
            Button({ model.sync(cloudMode, target, username, token, cloudPhrase) }, enabled = !loading) { Text("加密同步") }
        }
        StudyCard {
            Text("软件更新", style = MaterialTheme.typography.titleLarge)
            Text("当前版本 ${io.github.dkvkvk.verbafolio.BuildConfig.VERSION_NAME} · 从 GitHub Releases 检查正式版并校验 SHA-256。",
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            when (val st = updateState) {
                is UpdateUiState.Idle -> {}
                is UpdateUiState.Checking -> Text("正在检查更新…")
                is UpdateUiState.UpToDate -> Text("当前已是最新版本（${st.current}）。", color = MaterialTheme.colorScheme.primary)
                is UpdateUiState.Available -> {
                    Text("发现新版本 ${st.update.version}（${st.update.tag}）", style = MaterialTheme.typography.titleMedium,
                        color = MaterialTheme.colorScheme.primary)
                    if (st.update.notes.isNotBlank()) {
                        Text(st.update.notes, style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button({ model.downloadUpdate(st.update) }) { Text("下载并校验更新") }
                        OutlinedButton({
                            runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, st.update.releaseUrl.toUri())) }
                        }) { Text("查看详情") }
                    }
                }
                is UpdateUiState.Downloading -> {
                    Text("正在下载 ${st.update.version}（${(st.progress * 100).toInt()}%）…")
                    LinearProgressIndicator(progress = { st.progress }, modifier = Modifier.fillMaxWidth())
                }
                is UpdateUiState.Ready -> {
                    Text("新版本 ${st.update.version} 已通过 SHA-256 校验，可覆盖安装（保留学习数据）。",
                        color = MaterialTheme.colorScheme.primary)
                    Button({
                        runCatching { AppUpdater.launchInstaller(context, st.file) }
                            .onFailure { model.messages.tryEmit("无法拉起安装器，请点击「打开 Releases」手动安装。") }
                    }) { Text("安装更新") }
                }
                is UpdateUiState.Error -> Text(st.message, color = MaterialTheme.colorScheme.error)
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button({ model.checkUpdate() },
                    enabled = updateState !is UpdateUiState.Checking && updateState !is UpdateUiState.Downloading) { Text("检查更新") }
                OutlinedButton({
                    runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, AppUpdater.RELEASES_URL.toUri())) }
                }) { Text("打开 Releases") }
            }
        }
        StudyCard {
            TextButton({ advanced = !advanced }) { Text(if (advanced) "收起高级设置" else "高级设置") }
            if (advanced) {
                OutlinedTextField(optionalAudio, { optionalAudio = it }, label = { Text("自定义音频 HTTPS 目录") }, modifier = Modifier.fillMaxWidth())
                TextButton({ model.audioBase(optionalAudio) }) { Text("保存音频地址") }
            }
        }
    }
}

@Composable
private fun ArchiveCard(model: FolioModel) {
    val state by model.archive.collectAsStateWithLifecycle()
    val last by model.lastSyncAt.collectAsStateWithLifecycle()
    val stats by produceState<Pair<List<Pair<String, Int>>, Int>?>(null, state) {
        value = withContext(Dispatchers.Default) { ArchiveHealth.overview(state) to state.toString().toByteArray().size }
    }
    StudyCard {
        Text("本机学习档案概览", style = MaterialTheme.typography.titleLarge)
        val data = stats
        if (data == null) Text("正在统计…") else {
            val bytes = data.second
            val size = if (bytes < 1048576) "%.1f KiB".format(bytes / 1024.0) else "%.1f MiB".format(bytes / 1048576.0)
            val metrics = data.first.map { it.first to it.second.toString() } + ("档案估算体积" to size)
            for (pair in metrics.chunked(2)) Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                for ((name, value) in pair) Column(Modifier.weight(1f)) {
                    Text(name, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text(value, style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.primary)
                }
            }
        }
        Text("最近同步 · " + if (last == 0L) "尚未同步" else DateFormat.getDateTimeInstance().format(Date(last)),
            style = MaterialTheme.typography.bodySmall)
    }
}
