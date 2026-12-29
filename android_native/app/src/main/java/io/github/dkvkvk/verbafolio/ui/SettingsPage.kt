package io.github.dkvkvk.verbafolio.ui

import android.app.DatePickerDialog
import android.content.Intent
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.dkvkvk.verbafolio.BuildConfig
import io.github.dkvkvk.verbafolio.data.AppUpdater
import io.github.dkvkvk.verbafolio.data.UpdateUiState
import io.github.dkvkvk.verbafolio.domain.ArchiveHealth
import io.github.dkvkvk.verbafolio.domain.items
import io.github.dkvkvk.verbafolio.domain.obj
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.text.DateFormat
import java.time.LocalDate
import java.time.temporal.ChronoUnit
import java.util.Date

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun SettingsPage(model: FolioModel) {
    val palette by model.theme.collectAsStateWithLifecycle()
    val scheme by model.mode.collectAsStateWithLifecycle()
    val scale by model.scale.collectAsStateWithLifecycle()
    val goal by model.goal.collectAsStateWithLifecycle()
    val countdownDate by model.countdown.collectAsStateWithLifecycle()
    val gist by model.gist.collectAsStateWithLifecycle()
    val audioBase by model.audioBase.collectAsStateWithLifecycle()
    val loading by model.loading.collectAsStateWithLifecycle()
    val haptics by model.haptics.collectAsStateWithLifecycle()
    val preview by model.preview.collectAsStateWithLifecycle()
    val updateState by model.updateState.collectAsStateWithLifecycle()
    val plugins by model.plugins.plugins.collectAsStateWithLifecycle()
    val context = LocalContext.current

    var subpage by rememberSaveable { mutableStateOf("") }
    var passphrase by remember { mutableStateOf("") }
    var cloudPhrase by remember { mutableStateOf("") }
    var token by remember { mutableStateOf("") }
    var cloudMode by rememberSaveable { mutableStateOf("gist") }
    var otherBackup by rememberSaveable { mutableStateOf(false) }
    var target by rememberSaveable(cloudMode, gist) { mutableStateOf(if (cloudMode == "gist") gist else "") }
    var username by rememberSaveable { mutableStateOf("") }
    var optionalAudio by rememberSaveable(audioBase) { mutableStateOf(audioBase) }

    val export = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/json")) { uri ->
        uri?.let { model.export(it, passphrase) }
    }
    val import = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        uri?.let { model.import(it, passphrase) }
    }

    BackHandler(subpage.isNotEmpty()) { subpage = "" }

    // Keep merge preview dialog mounted regardless of active subpage
    preview?.let { plan ->
        AlertDialog(
            onDismissRequest = { model.finishImport(false) },
            title = { Text("导入前变更预览") },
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
            dismissButton = { TextButton({ model.finishImport(false) }) { Text("取消") } },
        )
    }

    if (subpage.isNotEmpty()) {
        val pageTitle = when (subpage) {
            "archive" -> "本机学习档案概览"
            "sync" -> "备份与跨端同步"
            "study" -> "每日目标与考试日期"
            "reminder" -> "每日研习提醒"
            "appearance" -> "主题配色与阅读设置"
            "advanced" -> "音频与高级源"
            "update" -> "检查更新与关于"
            else -> "设置"
        }
        Column(Modifier.widthIn(max = 760.dp).fillMaxSize().imePadding()) {
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                TextButton(onClick = { subpage = "" }) { Text("← 返回") }
                Text(pageTitle, style = MaterialTheme.typography.titleLarge, modifier = Modifier.weight(1f))
            }
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            Column(
                Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(PageSpace),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                when (subpage) {
                    "archive" -> {
                        ArchiveCard(model)
                        FilledTonalButton({ subpage = "sync" }, Modifier.fillMaxWidth()) {
                            Text("前往备份与跨端同步 →")
                        }
                    }

                    "sync" -> {
                        VerbaCloudCard(model.cloud, !loading && preview == null)
                        StudyCard {
                            Text("文件备份", style = MaterialTheme.typography.titleLarge)
                            Text("填写口令可导出加密备份。导入前请输入原口令，预览并确认后才合并。",
                                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            OutlinedTextField(
                                passphrase,
                                { passphrase = it },
                                label = { Text("备份口令（可选）") },
                                visualTransformation = PasswordVisualTransformation(),
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth(),
                            )
                            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Button({ export.launch("verba-folio-backup-${LocalDate.now()}.json") }) { Text("导出备份") }
                                OutlinedButton(
                                    { import.launch(arrayOf("application/json", "text/plain", "application/octet-stream")) },
                                    enabled = !loading,
                                ) { Text("导入备份") }
                            }
                        }
                        OutlinedButton({ otherBackup = !otherBackup }, Modifier.fillMaxWidth()) {
                            Text(if (otherBackup) "收起更多备份方式" else "更多备份方式")
                        }
                        if (otherBackup) StudyCard {
                            Text("其他加密同步渠道", style = MaterialTheme.typography.titleLarge)
                            Row(horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                                FilterChip(cloudMode == "gist", { cloudMode = "gist" }, { Text("GitHub Gist") })
                                FilterChip(cloudMode == "webdav", { cloudMode = "webdav" }, { Text("WebDAV") })
                            }
                            OutlinedTextField(
                                target,
                                { target = it },
                                label = { Text(if (cloudMode == "gist") "Gist 编号（可留空）" else "WebDAV HTTPS 地址") },
                                modifier = Modifier.fillMaxWidth(),
                                singleLine = true,
                            )
                            if (cloudMode == "webdav") {
                                OutlinedTextField(username, { username = it }, label = { Text("用户名") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                            }
                            OutlinedTextField(
                                token,
                                { token = it },
                                label = { Text(if (cloudMode == "gist") "GitHub 令牌" else "WebDAV 密码") },
                                modifier = Modifier.fillMaxWidth(),
                                visualTransformation = PasswordVisualTransformation(),
                                singleLine = true,
                            )
                            OutlinedTextField(
                                cloudPhrase,
                                { cloudPhrase = it },
                                label = { Text("与其他设备相同的同步口令") },
                                modifier = Modifier.fillMaxWidth(),
                                visualTransformation = PasswordVisualTransformation(),
                                singleLine = true,
                            )
                            Button({ model.sync(cloudMode, target, username, token, cloudPhrase) }, enabled = !loading) {
                                Text("加密同步")
                            }
                        }
                    }

                    "study" -> {
                        val today = LocalDate.now()
                        val leftDays = runCatching { ChronoUnit.DAYS.between(today, LocalDate.parse(countdownDate)) }.getOrNull()
                        StudyCard {
                            Text("每日词汇目标", style = MaterialTheme.typography.titleMedium)
                            Text("用于计算「今日」页面的完成度与桌面小组件状态。",
                                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            FlowRow(horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                                listOf(10, 20, 30, 50).forEach { value ->
                                    FilterChip(goal == value, { model.goal(value) }, { Text("$value 词") })
                                }
                            }
                        }
                        StudyCard {
                            Text("考试倒计时日期", style = MaterialTheme.typography.titleMedium)
                            Text(
                                when {
                                    leftDays == null -> "尚未设置目标考试日期"
                                    leftDays > 0 -> "当前目标：$countdownDate（还有 $leftDays 天）"
                                    leftDays == 0L -> "当前目标：$countdownDate（今天考试）"
                                    else -> "当前目标：$countdownDate（已过 ${-leftDays} 天）"
                                },
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.primary,
                            )
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Button({
                                    val selected = runCatching { LocalDate.parse(countdownDate) }.getOrDefault(today)
                                    DatePickerDialog(
                                        context,
                                        { _, y, m, d -> model.date(LocalDate.of(y, m + 1, d).toString()) },
                                        selected.year,
                                        selected.monthValue - 1,
                                        selected.dayOfMonth,
                                    ).show()
                                }) { Text("选择日期") }
                                if (countdownDate.isNotBlank()) {
                                    OutlinedButton({ model.date("") }) { Text("清除日期") }
                                }
                            }
                        }
                    }

                    "reminder" -> ReminderCard(model)

                    "appearance" -> {
                        StudyCard {
                            Text("配色方案", style = MaterialTheme.typography.titleMedium)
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
                            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                            Text("明暗模式", style = MaterialTheme.typography.titleMedium)
                            Row(horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                                listOf("system" to "跟随系统", "light" to "浅色", "dark" to "深色").forEach { (key, label) ->
                                    FilterChip(scheme == key, { model.appearance(scheme = key) }, { Text(label) })
                                }
                            }
                            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                            Text("阅读字号", style = MaterialTheme.typography.titleMedium)
                            Row(horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                                listOf(.9f to "小", 1f to "标准", 1.2f to "大").forEach { (size, label) ->
                                    FilterChip(scale == size, { model.appearance(size = size) }, { Text(label) })
                                }
                            }
                        }
                        Surface(shape = RoundedCornerShape(14.dp), color = MaterialTheme.colorScheme.surfaceVariant, modifier = Modifier.fillMaxWidth()) {
                            Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                Text("排版实时预览 · Verba Folio", style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.primary)
                                Text(
                                    "The pursuit of clarity begins with attentive reading. 拾词温故，慎思笃行。",
                                    style = MaterialTheme.typography.bodyLarge,
                                    fontFamily = FontFamily.Serif,
                                )
                            }
                        }
                    }

                    "advanced" -> {
                        StudyCard {
                            Text("自定义音频源", style = MaterialTheme.typography.titleMedium)
                            Text("留空使用默认官方多源自动回退；如需接入个人 Cloudflare R2 或镜像站，可填入 HTTPS 根目录。",
                                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            OutlinedTextField(
                                optionalAudio,
                                { optionalAudio = it },
                                label = { Text("自定义音频 HTTPS 目录") },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth(),
                            )
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Button({ model.audioBase(optionalAudio) }) { Text("保存音频地址") }
                                if (audioBase.isNotBlank()) {
                                    OutlinedButton({ optionalAudio = ""; model.audioBase("") }) { Text("恢复默认") }
                                }
                            }
                        }
                    }

                    "update" -> {
                        StudyCard {
                            Text("软件更新", style = MaterialTheme.typography.titleLarge)
                            Text(
                                "当前版本 ${BuildConfig.VERSION_NAME} · 从 GitHub Releases 检查正式版并校验 SHA-256。",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            when (val st = updateState) {
                                is UpdateUiState.Idle -> {}
                                is UpdateUiState.Checking -> Text("正在检查更新…")
                                is UpdateUiState.UpToDate -> Text("当前已是最新版本（${st.current}）。", color = MaterialTheme.colorScheme.primary)
                                is UpdateUiState.Available -> {
                                    Text("发现新版本 ${st.update.version}（${st.update.tag}）", style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.primary)
                                    if (st.update.notes.isNotBlank()) {
                                        Text(st.update.notes, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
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
                                    Text("新版本 ${st.update.version} 已通过 SHA-256 校验，可覆盖安装（保留学习数据）。", color = MaterialTheme.colorScheme.primary)
                                    Button({
                                        runCatching { AppUpdater.launchInstaller(context, st.file) }
                                            .onFailure { model.messages.tryEmit("无法拉起安装器，请点击「打开 Releases」手动安装。") }
                                    }) { Text("安装更新") }
                                }
                                is UpdateUiState.Error -> Text(st.message, color = MaterialTheme.colorScheme.error)
                            }
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Button(
                                    { model.checkUpdate() },
                                    enabled = updateState !is UpdateUiState.Checking && updateState !is UpdateUiState.Downloading,
                                ) { Text("检查更新") }
                                OutlinedButton({
                                    runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, AppUpdater.RELEASES_URL.toUri())) }
                                }) { Text("打开 Releases") }
                            }
                        }
                    }
                }
            }
        }
        return
    }

    val paletteLabel = when (palette) {
        "moss" -> "晴空碧青"
        "paper" -> "温润暖纸"
        else -> "瓷白靛蓝"
    }
    val schemeLabel = when (scheme) {
        "light" -> "浅色"
        "dark" -> "深色"
        else -> "跟随系统"
    }
    val scaleLabel = when {
        scale < .95f -> "小"
        scale > 1.1f -> "大"
        else -> "标准"
    }
    val enabledPluginCount = plugins.count { it.installed && it.enabled }

    // Main grouped Settings list — clean, calm, scannable in one screen
    Column(
        Modifier.widthIn(max = 760.dp).fillMaxSize().verticalScroll(rememberScrollState()).padding(PageSpace),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Heading("我的", "素笺研习 · v${BuildConfig.VERSION_NAME}")

        SettingsSection("学习档案") {
            SettingsRow(
                title = "本机学习档案概览",
                subtitle = "查看词卡、答题、笔记体积与最近同步时间",
                onClick = { subpage = "archive" },
            )
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            SettingsRow(
                title = "账号登录与云同步",
                subtitle = "注册账号 · 云端自动保存 · 文件备份",
                onClick = { subpage = "sync" },
            )
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            SettingsRow(
                title = "离线资源管理",
                subtitle = "真题题库、词书与听力音频离线缓存",
                onClick = { model.offline.value = true },
            )
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            SettingsRow(
                title = "插件中心",
                subtitle = "官方 ${plugins.size} 款按需扩展 · 已启用 $enabledPluginCount 款",
                modifier = Modifier.testTag("open-plugins-center"),
                onClick = { model.pluginCenterOpen.value = true },
            )
        }

        SettingsSection("学习偏好") {
            SettingsRow(
                title = "每日目标与考试日期",
                subtitle = "每日 $goal 词" + if (countdownDate.isNotBlank()) " · 考试 $countdownDate" else " · 点击设置倒计时",
                onClick = { subpage = "study" },
            )
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            SettingsRow(
                title = "每日研习提醒",
                subtitle = "定时提醒打卡与学习通知开关",
                onClick = { subpage = "reminder" },
            )
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            SettingsRow(
                title = "音频与高级源",
                subtitle = if (audioBase.isBlank()) "默认多源自动回退" else "已配置自定义 HTTPS 目录",
                onClick = { subpage = "advanced" },
            )
        }

        SettingsSection("外观与交互") {
            SettingsRow(
                title = "主题与深色模式",
                subtitle = "$paletteLabel · $schemeLabel · 字号$scaleLabel",
                onClick = { subpage = "appearance" },
            )
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            Row(
                Modifier.fillMaxWidth().heightIn(min = 52.dp).padding(vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text("翻卡与判分触觉反馈", style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
                    Text("翻卡、滑动与交卷时的轻触振动", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                Switch(haptics, model::touchFeedback, Modifier.testTag("touch-feedback"))
            }
        }

        SettingsSection("其他") {
            SettingsRow(
                title = "使用指引",
                subtitle = "分步箭头导览，随时重温核心功能",
                onClick = { model.openTour() },
            )
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            SettingsRow(
                title = "检查更新与关于",
                subtitle = "当前 v${BuildConfig.VERSION_NAME} · 官方 Releases SHA-256 校验",
                onClick = { subpage = "update" },
            )
        }
    }
}

@Composable
private fun SettingsSection(title: String, content: @Composable ColumnScope.() -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(
            title,
            style = MaterialTheme.typography.labelLarge,
            color = MaterialTheme.colorScheme.primary,
            modifier = Modifier.padding(horizontal = 4.dp),
        )
        StudyCard {
            content()
        }
    }
}

@Composable
private fun SettingsRow(
    title: String,
    subtitle: String,
    modifier: Modifier = Modifier,
    onClick: () -> Unit,
) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = 54.dp)
            .clickable(onClick = onClick)
            .padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(title, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
            Text(
                subtitle,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Text("›", style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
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
        Text(
            "最近同步 · " + if (last == 0L) "尚未同步" else DateFormat.getDateTimeInstance().format(Date(last)),
            style = MaterialTheme.typography.bodySmall,
        )
    }
}
