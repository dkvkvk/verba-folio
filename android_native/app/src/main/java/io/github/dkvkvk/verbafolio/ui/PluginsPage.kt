package io.github.dkvkvk.verbafolio.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Slider
import androidx.compose.material3.SuggestionChip
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.dkvkvk.verbafolio.data.PluginEntry
import io.github.dkvkvk.verbafolio.data.PluginSpecs
import io.github.dkvkvk.verbafolio.data.PluginState
import io.github.dkvkvk.verbafolio.domain.Practice
import io.github.dkvkvk.verbafolio.domain.items
import io.github.dkvkvk.verbafolio.domain.num
import io.github.dkvkvk.verbafolio.domain.obj
import io.github.dkvkvk.verbafolio.domain.rows
import io.github.dkvkvk.verbafolio.domain.str
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.util.Locale
import kotlin.math.roundToInt

private fun copyToClipboard(context: Context, text: String, onCopied: (String) -> Unit) {
    val manager = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
    if (manager != null) {
        manager.setPrimaryClip(ClipData.newPlainText("verba-folio", text))
        onCopied("已复制到剪贴板")
    } else {
        onCopied("当前设备无法访问剪贴板")
    }
}

@Composable
private fun PluginGuideDialog(
    entry: PluginEntry,
    canExport: Boolean = false,
    onExport: (() -> Unit)? = null,
    onDismiss: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(entry.name) },
        text = {
            Column(
                Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    "${entry.category} · v${entry.version} · ${PluginSpecs.formatBytes(entry.totalBytes)}",
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.primary,
                )
                Text(entry.description, style = MaterialTheme.typography.bodyMedium)
                HorizontalDivider()
                Text("使用指南", style = MaterialTheme.typography.titleSmall)
                val steps = entry.guide.ifEmpty { listOf("安装并启用后，可在插件中心或「今日」页直接打开使用。") }
                steps.forEachIndexed { idx, step ->
                    Text("${idx + 1}. $step", style = MaterialTheme.typography.bodySmall)
                }
                if (entry.files.isNotEmpty()) {
                    HorizontalDivider()
                    Text("SHA-256 校验清单", style = MaterialTheme.typography.labelMedium)
                    entry.files.forEach { f ->
                        Text(
                            "• ${f.path} (${PluginSpecs.formatBytes(f.bytes)}) · ${f.sha256.take(12)}…",
                            style = MaterialTheme.typography.bodySmall,
                            fontFamily = FontFamily.Monospace,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        },
        dismissButton = if (canExport && onExport != null) {
            { TextButton(onClick = onExport) { Text("导出离线包") } }
        } else {
            null
        },
        confirmButton = { Button(onClick = onDismiss) { Text("关闭") } },
    )
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun PluginsCenterPage(model: FolioModel) {
    val context = LocalContext.current
    val plugins by model.plugins.plugins.collectAsStateWithLifecycle()
    val busy by model.plugins.busy.collectAsStateWithLifecycle()
    val refreshing by model.plugins.refreshing.collectAsStateWithLifecycle()
    val mirrorBase by model.plugins.mirrorBase.collectAsStateWithLifecycle()
    val hiddenModules by model.plugins.hiddenModules.collectAsStateWithLifecycle()
    var query by rememberSaveable { mutableStateOf("") }
    var category by rememberSaveable { mutableStateOf("全部") }
    var mirrorDraft by rememberSaveable(mirrorBase) { mutableStateOf(mirrorBase) }
    var showSources by rememberSaveable { mutableStateOf(mirrorBase.isNotEmpty()) }
    var guideState by remember { mutableStateOf<PluginState?>(null) }
    var confirmUninstall by remember { mutableStateOf<PluginEntry?>(null) }
    var pendingExportId by remember { mutableStateOf<String?>(null) }

    val importLauncher = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        runCatching {
            context.contentResolver.openInputStream(uri)?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }
                ?: error("无法读取所选文件")
        }.onSuccess { text ->
            model.importPluginBundle(text)
        }.onFailure { err ->
            model.messages.tryEmit("读取离线包失败：${err.message ?: "请重试"}")
        }
    }

    val exportLauncher = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/json")) { uri ->
        val pid = pendingExportId
        pendingExportId = null
        if (uri == null || pid == null) return@rememberLauncherForActivityResult
        model.plugins.exportBundle(pid).onSuccess { json ->
            runCatching {
                context.contentResolver.openOutputStream(uri)?.use { it.write(json.toByteArray(Charsets.UTF_8)) }
                    ?: error("无法写入目标文件")
            }.onSuccess {
                model.messages.tryEmit("已导出离线插件包。")
            }.onFailure { err ->
                model.messages.tryEmit("导出失败：${err.message ?: "请重试"}")
            }
        }.onFailure { err ->
            model.messages.tryEmit("导出失败：${err.message ?: "请重试"}")
        }
    }

    BackHandler { model.pluginCenterOpen.value = false }

    guideState?.let { st ->
        PluginGuideDialog(
            entry = st.entry,
            canExport = st.installed,
            onExport = {
                pendingExportId = st.entry.id
                val ver = st.installedVersion.ifBlank { st.entry.version }
                exportLauncher.launch("${st.entry.id}-v$ver.vfplugin.json")
            },
            onDismiss = { guideState = null },
        )
    }
    confirmUninstall?.let { entry ->
        AlertDialog(
            onDismissRequest = { confirmUninstall = null },
            title = { Text("卸载插件") },
            text = { Text("确定卸载「${entry.name}」并清理本地插件缓存？后续可随时重新按需下载。") },
            confirmButton = {
                Button(onClick = {
                    model.uninstallPlugin(entry.id)
                    confirmUninstall = null
                }) { Text("确认卸载") }
            },
            dismissButton = { TextButton(onClick = { confirmUninstall = null }) { Text("取消") } },
        )
    }

    val installedCount = plugins.count { it.installed }
    val enabledCount = plugins.count { it.enabled }
    val updateCount = plugins.count { it.hasUpdate }
    val categories = remember(plugins) {
        listOf("全部", "已安装") + PluginSpecs.CATEGORY_ORDER.filter { cat -> plugins.any { it.entry.category == cat } }
    }
    val q = query.trim().lowercase(Locale.ROOT)
    val filtered = remember(plugins, category, q) {
        plugins.filter { st ->
            val catMatch = when (category) {
                "全部" -> true
                "已安装" -> st.installed
                else -> st.entry.category == category
            }
            if (!catMatch) return@filter false
            if (q.isEmpty()) return@filter true
            val hay = "${st.entry.name} ${st.entry.tabTitle} ${st.entry.category} ${st.entry.description} ${st.entry.tags.joinToString(" ")}"
                .lowercase(Locale.ROOT)
            q in hay
        }
    }

    Column(Modifier.fillMaxSize()) {
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            TextButton(onClick = { model.pluginCenterOpen.value = false }) { Text("← 返回") }
            Text("插件中心", style = MaterialTheme.typography.headlineMedium, modifier = Modifier.weight(1f))
            OutlinedButton(
                onClick = { model.refreshPlugins() },
                enabled = !refreshing,
            ) { Text(if (refreshing) "刷新中…" else "刷新目录") }
        }
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        LazyColumn(
            modifier = Modifier.weight(1f).fillMaxWidth().padding(PageSpace).testTag("plugins-center-list"),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
        item {
            Text(
                "核心安装包保持轻量，${plugins.size} 款官方英语扩展均按需从 GitHub 下载并校验 SHA-256，可随时启用、停用或卸载。",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        item {
            StudyCard {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    MetricItem("扩展库", "${plugins.size}")
                    MetricItem("已安装", "$installedCount")
                    MetricItem("已启用", "$enabledCount")
                    MetricItem("待升级", "$updateCount")
                }
                if (updateCount > 0) {
                    Button(
                        onClick = { model.upgradeAllPlugins() },
                        modifier = Modifier.fillMaxWidth(),
                        enabled = busy.isEmpty(),
                    ) { Text("全部升级 ($updateCount)") }
                }
            }
        }
        item {
            StudyCard {
                OutlinedTextField(
                    value = query,
                    onValueChange = { query = it },
                    label = { Text("搜索插件名称、场景或标签") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    categories.forEach { cat ->
                        val count = when (cat) {
                            "全部" -> plugins.size
                            "已安装" -> installedCount
                            else -> plugins.count { it.entry.category == cat }
                        }
                        FilterChip(
                            selected = category == cat,
                            onClick = { category = cat },
                            label = { Text("$cat ($count)") },
                        )
                    }
                }
            }
        }
        if (filtered.isEmpty()) {
            item {
                StudyCard {
                    Text("没有找到符合条件的插件，试试切换分类或清空搜索。", color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        } else {
            items(filtered, key = { it.entry.id }) { st ->
                PluginCatalogCard(
                    state = st,
                    isBusy = st.entry.id in busy,
                    onGuide = { guideState = st },
                    onInstall = { model.installPlugin(st.entry.id) },
                    onOpen = { model.openPluginId.value = st.entry.id },
                    onToggle = { model.togglePlugin(st.entry.id, !st.enabled) },
                    onUninstall = { confirmUninstall = st.entry },
                )
            }
        }
        item {
            StudyCard {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Text("镜像源与离线导入", style = MaterialTheme.typography.titleMedium)
                    TextButton(onClick = { showSources = !showSources }) {
                        Text(if (showSources) "收起" else "展开")
                    }
                }
                if (showSources) {
                    Text(
                        "默认按 GitHub Raw → jsDelivr 回退；可配置自定义 HTTPS 镜像，或导入 .vfplugin.json 离线包。",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    OutlinedTextField(
                        value = mirrorDraft,
                        onValueChange = { mirrorDraft = it },
                        label = { Text("自定义插件镜像基地址（可选）") },
                        placeholder = { Text("https://mirror.example.com/plugins") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Button(onClick = { model.setPluginMirror(mirrorDraft) }) { Text("保存镜像") }
                        if (mirrorBase.isNotEmpty()) {
                            OutlinedButton(onClick = {
                                mirrorDraft = ""
                                model.setPluginMirror("")
                            }) { Text("恢复默认") }
                        }
                        FilledTonalButton(onClick = {
                            importLauncher.launch(arrayOf("application/json", "text/plain", "*/*"))
                        }) { Text("导入离线插件包") }
                    }
                }
            }
        }
        item {
            val minimal = PluginSpecs.OPTIONAL_MODULES.all { it.id in hiddenModules }
            StudyCard {
                Text("内置功能模块（精简模式）", style = MaterialTheme.typography.titleMedium)
                Text(
                    "只用背词和刷真题？可隐藏非核心模块，让主导航保持极简清爽。",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (minimal) {
                        Button(onClick = { model.setMinimalMode(true) }) { Text("精简基础版") }
                        OutlinedButton(onClick = { model.setMinimalMode(false) }) { Text("开启全部模块") }
                    } else {
                        OutlinedButton(onClick = { model.setMinimalMode(true) }) { Text("切换精简基础版") }
                        Button(onClick = { model.setMinimalMode(false) }) { Text("全部内置模块") }
                    }
                }
                PluginSpecs.OPTIONAL_MODULES.forEach { mod ->
                    val enabled = mod.id !in hiddenModules
                    Row(
                        Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(Modifier.weight(1f).padding(end = 12.dp)) {
                            Text(mod.title, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
                            Text(mod.desc, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        Switch(checked = enabled, onCheckedChange = { model.toggleBuiltinModule(mod.id, it) })
                    }
                }
            }
        }
        }
    }
}

@Composable
private fun MetricItem(label: String, value: String) {
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Text(value, style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.primary)
        Text(label, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PluginCatalogCard(
    state: PluginState,
    isBusy: Boolean,
    onGuide: () -> Unit,
    onInstall: () -> Unit,
    onOpen: () -> Unit,
    onToggle: () -> Unit,
    onUninstall: () -> Unit,
) {
    val entry = state.entry
    val statusText = when {
        isBusy -> "下载校验中…"
        state.hasUpdate -> "可升级 v${entry.version}"
        state.installed && state.enabled -> "已启用"
        state.installed -> "已停用"
        else -> "未安装"
    }
    StudyCard(Modifier.testTag("plugin-card-${entry.id}")) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            Text(
                "${entry.category} · v${state.installedVersion.ifBlank { entry.version }} · ${PluginSpecs.formatBytes(entry.totalBytes)}",
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Text(
                statusText,
                style = MaterialTheme.typography.labelMedium,
                color = if (state.enabled || state.hasUpdate) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        Text(entry.name, style = MaterialTheme.typography.titleMedium)
        Text(entry.description, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (entry.tags.isNotEmpty()) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                entry.tags.take(4).forEach { tag ->
                    Text("#$tag", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            TextButton(onClick = onGuide) { Text("指南") }
            if (!state.installed) {
                Button(onClick = onInstall, enabled = !isBusy) {
                    Text(if (isBusy) "安装中…" else "下载安装")
                }
            } else {
                if (state.enabled) {
                    Button(onClick = onOpen) { Text("打开使用") }
                }
                if (state.hasUpdate) {
                    FilledTonalButton(onClick = onInstall, enabled = !isBusy) { Text("升级") }
                }
                OutlinedButton(onClick = onToggle) { Text(if (state.enabled) "停用" else "启用") }
                TextButton(onClick = onUninstall) { Text("卸载", color = MaterialTheme.colorScheme.error) }
            }
        }
    }
}

// ---- Native Material 3 Plugin Workspace (all 5 declarative view types, ZERO WebView) ----

@Composable
internal fun PluginWorkspacePage(model: FolioModel, pluginId: String) {
    BackHandler { model.openPluginId.value = null }
    val loaded = remember(pluginId) { model.plugins.loadPluginData(pluginId) }
    var showGuide by remember { mutableStateOf(false) }

    if (loaded == null) {
        Column(Modifier.fillMaxSize().padding(PageSpace), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            TextButton(onClick = { model.openPluginId.value = null }) { Text("← 返回") }
            StudyCard {
                Text("扩展插件未就绪", style = MaterialTheme.typography.titleLarge)
                Text("该插件尚未安装或已停用，请先在插件中心下载启用。")
                Button(onClick = {
                    model.openPluginId.value = null
                    model.pluginCenterOpen.value = true
                }) { Text("前往插件中心") }
            }
        }
        return
    }

    val (entry, data) = loaded
    if (showGuide) {
        PluginGuideDialog(entry) { showGuide = false }
    }

    Column(Modifier.fillMaxSize()) {
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            TextButton(onClick = { model.openPluginId.value = null }) { Text("← 返回") }
            Column(Modifier.weight(1f)) {
                Text(entry.name, style = MaterialTheme.typography.titleMedium)
                Text("${entry.category} · v${entry.version}", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            TextButton(onClick = { showGuide = true }) { Text("指南") }
        }
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        when (entry.view) {
            "lexicon" -> LexiconPluginView(model, entry, data)
            "grammar" -> GrammarPluginView(model, data)
            "planner" -> PlannerPluginView(model, entry.id, data)
            "calculator" -> CalculatorPluginView(data)
            else -> GuidePluginView(model, entry, data)
        }
    }
}

private data class LexItem(
    val group: String,
    val term: String,
    val meaning: String,
    val detail: String,
    val example: String,
    val collectTerm: String,
)

private data class QuizQuestion(val item: LexItem, val options: List<String>)

private data class PhasePlan(
    val id: String,
    val name: String,
    val goal: String,
    val tasks: List<String>,
    val start: Int,
    val end: Int,
    val hours: String,
)

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun LexiconPluginView(model: FolioModel, entry: PluginEntry, data: JsonObject) {
    val archive by model.archive.collectAsStateWithLifecycle()
    val knownKeys = remember(archive) {
        archive.obj("snapshot").rows("vocabulary").map { Practice.wordKey(it.str("term")) }.toSet()
    }
    val speak = rememberPronounce(model)
    val allItems = remember(data) {
        data.rows("items").map { row ->
            LexItem(
                group = row.str("group"),
                term = row.str("term"),
                meaning = row.str("meaning"),
                detail = row.str("detail"),
                example = row.str("example"),
                collectTerm = row.str("collectTerm").ifBlank { row.str("term") },
            )
        }
    }
    val groups = remember(allItems) { listOf("全部") + allItems.map { it.group }.filter { it.isNotBlank() }.distinct() }
    var selectedGroup by rememberSaveable { mutableStateOf("全部") }
    var query by rememberSaveable { mutableStateOf("") }
    var quizQuestions by remember { mutableStateOf<List<QuizQuestion>?>(null) }
    var quizIndex by remember { mutableIntStateOf(0) }
    var quizCorrect by remember { mutableIntStateOf(0) }
    var quizChosen by remember { mutableStateOf<String?>(null) }

    fun startQuiz() {
        val pool = allItems.filter { selectedGroup == "全部" || it.group == selectedGroup }.ifEmpty { allItems }.shuffled()
        val qs = pool.take(10).map { item ->
            val distractors = allItems.filter { it !== item && it.meaning != item.meaning }
                .shuffled().take(3).map { it.meaning }
            QuizQuestion(item, (listOf(item.meaning) + distractors).shuffled())
        }
        quizQuestions = qs
        quizIndex = 0
        quizCorrect = 0
        quizChosen = null
    }

    val activeQuiz = quizQuestions
    if (activeQuiz != null) {
        Column(
            Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(PageSpace),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (quizIndex >= activeQuiz.size) {
                StudyCard {
                    Text("本轮速测完成", style = MaterialTheme.typography.titleLarge)
                    Text("$quizCorrect / ${activeQuiz.size}", style = MaterialTheme.typography.headlineMedium, color = MaterialTheme.colorScheme.primary)
                    val pct = if (activeQuiz.isEmpty()) 0 else (quizCorrect * 100 / activeQuiz.size)
                    Text("正确率 $pct%，建议将错题或生疏词条收入个人词本巩固。")
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(onClick = ::startQuiz) { Text("再来一轮") }
                        OutlinedButton(onClick = { quizQuestions = null }) { Text("返回列表") }
                    }
                }
            } else {
                val q = activeQuiz[quizIndex]
                StudyCard {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(q.item.group.ifBlank { "自测" }, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
                        Text("第 ${quizIndex + 1} / ${activeQuiz.size} 题 · 已对 $quizCorrect", style = MaterialTheme.typography.labelMedium)
                    }
                    Text(q.item.term, style = MaterialTheme.typography.headlineSmall)
                    q.options.forEach { opt ->
                        val chosen = quizChosen
                        val isCorrectOpt = chosen != null && opt == q.item.meaning
                        if (isCorrectOpt) {
                            Button(onClick = {}, enabled = false, modifier = Modifier.fillMaxWidth()) { Text(opt) }
                        } else {
                            OutlinedButton(
                                onClick = {
                                    quizChosen = opt
                                    if (opt == q.item.meaning) quizCorrect++
                                },
                                enabled = chosen == null,
                                modifier = Modifier.fillMaxWidth(),
                            ) { Text(opt) }
                        }
                    }
                    if (quizChosen != null) {
                        val right = quizChosen == q.item.meaning
                        Text(
                            if (right) "回答正确" else "正确答案：${q.item.meaning}",
                            style = MaterialTheme.typography.titleSmall,
                            color = if (right) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.error,
                        )
                        if (q.item.detail.isNotBlank()) Text(q.item.detail, style = MaterialTheme.typography.bodySmall)
                        if (q.item.example.isNotBlank()) Text(q.item.example, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Button(onClick = {
                                quizIndex++
                                quizChosen = null
                            }) { Text(if (quizIndex + 1 < activeQuiz.size) "下一题" else "查看成绩") }
                            OutlinedButton(onClick = {
                                val target = q.item.collectTerm.substringBefore('/').substringBefore('·').trim()
                                model.collect(target, q.item.example, q.item.meaning, entry.tabTitle)
                            }) { Text("收入词本") }
                        }
                    }
                    TextButton(onClick = { quizQuestions = null }) { Text("退出自测") }
                }
            }
        }
        return
    }

    val q = query.trim().lowercase(Locale.ROOT)
    val filtered = remember(allItems, selectedGroup, q) {
        allItems.filter { item ->
            if (selectedGroup != "全部" && item.group != selectedGroup) return@filter false
            if (q.isEmpty()) return@filter true
            "${item.term} ${item.meaning} ${item.detail} ${item.example}".lowercase(Locale.ROOT).contains(q)
        }
    }

    LazyColumn(
        Modifier.fillMaxSize().padding(PageSpace),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            StudyCard {
                OutlinedTextField(
                    value = query,
                    onValueChange = { query = it },
                    label = { Text("搜索词条、释义或例句") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    groups.forEach { g ->
                        FilterChip(selected = selectedGroup == g, onClick = { selectedGroup = g }, label = { Text(g) })
                    }
                }
                FlowRow(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(
                        "共 ${filtered.size} 条",
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.align(Alignment.CenterVertically),
                    )
                    OutlinedButton(
                        onClick = {
                            var added = 0
                            filtered.take(40).forEach { item ->
                                val t = item.collectTerm.substringBefore('/').substringBefore('·').substringBefore('(').trim()
                                if (t.isNotEmpty() && Practice.wordKey(t) !in knownKeys) {
                                    model.collect(t, item.example, item.meaning, entry.tabTitle)
                                    added++
                                }
                            }
                            model.messages.tryEmit(if (added > 0) "已批量收入 $added 个新词条到词本。" else "本组词条均已在个人词本中。")
                        },
                        enabled = filtered.isNotEmpty(),
                    ) { Text("一键收入本组") }
                    Button(onClick = ::startQuiz, enabled = allItems.size >= 4) { Text("快速自测") }
                }
            }
        }
        items(filtered, key = { "${it.group}:${it.term}" }) { item ->
            val target = item.collectTerm.substringBefore('/').substringBefore('·').trim()
            val collected = Practice.wordKey(target) in knownKeys
            StudyCard {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Text(item.group, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
                    Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        TextButton(onClick = { speak(target) }) { Text("听发音") }
                        if (collected) {
                            TextButton(onClick = {}) { Text("已在词本") }
                        } else {
                            FilledTonalButton(onClick = {
                                model.collect(target, item.example, item.meaning, entry.tabTitle)
                            }) { Text("收入词本") }
                        }
                    }
                }
                Text(item.term, style = MaterialTheme.typography.titleMedium, fontFamily = FontFamily.Serif)
                Text(item.meaning, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
                if (item.detail.isNotBlank()) {
                    Text(item.detail, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                if (item.example.isNotBlank()) {
                    Text(item.example, style = MaterialTheme.typography.bodySmall, fontFamily = FontFamily.Serif)
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun GuidePluginView(model: FolioModel, entry: PluginEntry, data: JsonObject) {
    val context = LocalContext.current
    val sections = remember(data) { data.rows("sections") }
    val groups = remember(sections) { listOf("全部") + sections.map { it.str("group") }.filter { it.isNotBlank() }.distinct() }
    var selectedGroup by rememberSaveable { mutableStateOf("全部") }
    var query by rememberSaveable { mutableStateOf("") }
    val isTranslation = remember(entry) {
        entry.id.contains("translat", ignoreCase = true) || entry.name.contains("翻译")
    }
    val q = query.trim().lowercase(Locale.ROOT)
    val filtered = remember(sections, selectedGroup, q) {
        sections.filter { row ->
            if (selectedGroup != "全部" && row.str("group") != selectedGroup) return@filter false
            if (q.isEmpty()) return@filter true
            val pts = row.items("points").mapNotNull { (it as? JsonPrimitive)?.content }.joinToString(" ")
            "${row.str("title")} ${row.str("summary")} $pts".lowercase(Locale.ROOT).contains(q)
        }
    }

    LazyColumn(
        Modifier.fillMaxSize().padding(PageSpace),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            StudyCard {
                OutlinedTextField(
                    value = query,
                    onValueChange = { query = it },
                    label = { Text("搜索模板、技巧或表达") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    groups.forEach { g ->
                        FilterChip(selected = selectedGroup == g, onClick = { selectedGroup = g }, label = { Text(g) })
                    }
                }
            }
        }
        items(filtered, key = { "${it.str("group")}:${it.str("title")}" }) { row ->
            val pts = row.items("points").mapNotNull { (it as? JsonPrimitive)?.content }
            val copyText = "${row.str("title")}\n${row.str("summary")}\n\n${pts.joinToString("\n")}"
            val promptText = "${row.str("title")}\n${row.str("summary")}\n\n参考要点：\n${pts.mapIndexed { i, p -> "${i + 1}. $p" }.joinToString("\n")}"
            StudyCard {
                Text(
                    listOf(row.str("group"), row.str("badge")).filter { it.isNotBlank() }.joinToString(" · "),
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.primary,
                )
                Text(row.str("title"), style = MaterialTheme.typography.titleMedium)
                if (row.str("summary").isNotBlank()) {
                    Text(row.str("summary"), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                pts.forEach { pt ->
                    Text("• $pt", style = MaterialTheme.typography.bodyMedium)
                }
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    FilledTonalButton(onClick = {
                        model.handoffToWritingStudio(
                            title = row.str("title"),
                            prompt = promptText,
                            starterDraft = pts.joinToString("\n\n"),
                            type = if (isTranslation) "translation" else "writing",
                        )
                    }) { Text("发送到写译工坊") }
                    OutlinedButton(onClick = {
                        copyToClipboard(context, copyText) { model.messages.tryEmit(it) }
                    }) { Text("复制内容") }
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun GrammarPluginView(model: FolioModel, data: JsonObject) {
    val context = LocalContext.current
    val patterns = remember(data) { data.rows("patterns") }
    var text by rememberSaveable { mutableStateOf(data.str("sampleSentence")) }
    val analysis = remember(text) { PluginSpecs.analyzeSentence(text) }
    val primaryColor = MaterialTheme.colorScheme.primary
    val primaryBg = MaterialTheme.colorScheme.primaryContainer
    val tertiaryBg = MaterialTheme.colorScheme.surfaceVariant
    val mutedColor = MaterialTheme.colorScheme.onSurfaceVariant

    val highlighted = remember(analysis, primaryColor, primaryBg, tertiaryBg, mutedColor) {
        buildAnnotatedString {
            for (tok in analysis.tokens) {
                when (tok.kind) {
                    "logic" -> withStyle(SpanStyle(color = primaryColor, background = primaryBg, fontWeight = FontWeight.Bold)) { append(tok.text) }
                    "clause" -> withStyle(SpanStyle(color = primaryColor, fontWeight = FontWeight.SemiBold, background = tertiaryBg)) { append(tok.text) }
                    "insert" -> withStyle(SpanStyle(color = mutedColor, fontStyle = FontStyle.Italic, background = tertiaryBg)) { append(tok.text) }
                    else -> append(tok.text)
                }
            }
        }
    }

    LazyColumn(
        Modifier.fillMaxSize().padding(PageSpace),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            StudyCard {
                Text("长难句本地拆解实验室", style = MaterialTheme.typography.titleLarge)
                OutlinedTextField(
                    value = text,
                    onValueChange = { text = it },
                    label = { Text("粘贴任意英文长难句") },
                    minLines = 3,
                    modifier = Modifier.fillMaxWidth(),
                )
                Text(
                    "词数 ${analysis.words} · 逻辑 ${analysis.logic} · 从句 ${analysis.clauses} · 插入 ${analysis.inserts}",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    OutlinedButton(onClick = {
                        val clean = text.trim()
                        if (clean.isEmpty()) {
                            model.messages.tryEmit("请先输入英文句子。")
                        } else {
                            val note = "原句：$clean\n统计：词数 ${analysis.words} · 逻辑 ${analysis.logic} · 从句 ${analysis.clauses} · 插入 ${analysis.inserts}\n建议：\n${analysis.advice.joinToString("\n") { "- $it" }}"
                            copyToClipboard(context, note) { model.messages.tryEmit(it) }
                        }
                    }) { Text("复制拆解笔记") }
                    FilledTonalButton(onClick = {
                        val clean = text.trim()
                        if (clean.isEmpty()) {
                            model.messages.tryEmit("请先输入或载入一个长难句。")
                        } else {
                            model.handoffToWritingStudio(
                                title = "长难句仿写练习",
                                prompt = "参考原句：\n$clean\n\n拆解提示：\n${analysis.advice.joinToString("\n")}",
                                starterDraft = "",
                                type = "writing",
                            )
                        }
                    }) { Text("去写译工坊仿写") }
                    TextButton(onClick = { text = "" }) { Text("清空") }
                }
                if (highlighted.isNotEmpty()) {
                    Text(highlighted, style = MaterialTheme.typography.bodyLarge, fontFamily = FontFamily.Serif)
                }
                analysis.advice.forEach { tip ->
                    Text("• $tip", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
        items(patterns, key = { it.str("name") }) { pat ->
            StudyCard {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Text(pat.str("group"), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
                    OutlinedButton(onClick = { text = pat.str("example") }) { Text("载入实验室") }
                }
                Text(pat.str("name"), style = MaterialTheme.typography.titleMedium)
                Text(pat.str("formula"), style = MaterialTheme.typography.bodySmall, fontFamily = FontFamily.Monospace)
                Text(pat.str("tip"), style = MaterialTheme.typography.bodySmall)
                Text(pat.str("example"), style = MaterialTheme.typography.bodyMedium, fontFamily = FontFamily.Serif)
                Text(pat.str("breakdown"), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PlannerPluginView(model: FolioModel, pluginId: String, data: JsonObject) {
    val context = LocalContext.current
    val examsObj = remember(data) { data.obj("exams") }
    val examKeys = remember(examsObj) { examsObj.keys.toList() }
    val phases = remember(data) { data.rows("phases") }
    val currentExam by model.exam.collectAsStateWithLifecycle()
    var selectedExam by rememberSaveable(pluginId) { mutableStateOf(if (currentExam in examKeys) currentExam else examKeys.firstOrNull().orEmpty()) }
    var days by rememberSaveable(pluginId) { mutableIntStateOf(if (pluginId == "sprint-7day-kit") 7 else 60) }
    var dailyMins by rememberSaveable(pluginId) { mutableIntStateOf(if (pluginId == "sprint-7day-kit") 120 else 90) }
    var checkTick by remember { mutableIntStateOf(0) }
    fun checkKey(phId: String, idx: Int) = if (pluginId == "exam-planner") "$selectedExam:$phId:$idx" else "$pluginId:$selectedExam:$phId:$idx"

    val schedule = remember(phases, days, dailyMins) {
        var cursor = 1
        var rem = days
        phases.mapIndexed { idx, ph ->
            val ratio = ph.num("ratio", 0.25)
            val span = if (idx == phases.lastIndex) rem.coerceAtLeast(1) else (days * ratio).roundToInt().coerceAtLeast(1)
            rem = (rem - span).coerceAtLeast(1)
            val start = cursor
            val end = (start + span - 1).coerceAtMost(days)
            cursor = end + 1
            val actual = (end - start + 1).coerceAtLeast(1)
            val hours = String.format(Locale.ROOT, "%.1f", actual * dailyMins / 60.0)
            PhasePlan(
                id = ph.str("id"),
                name = ph.str("name"),
                goal = ph.str("goal"),
                tasks = ph.items("tasks").mapNotNull { (it as? JsonPrimitive)?.content },
                start = start,
                end = end,
                hours = hours,
            )
        }
    }

    val examInfo = examsObj.obj(selectedExam)
    val focuses = examInfo.items("focus").mapNotNull { (it as? JsonPrimitive)?.content }

    fun toMarkdown(): String = buildString {
        appendLine("# ${examInfo.str("name").ifBlank { selectedExam }} · $days 天冲刺备考计划")
        appendLine("- 每日投入：$dailyMins 分钟（预计总计 ${String.format(Locale.ROOT, "%.1f", days * dailyMins / 60.0)} 小时）")
        appendLine("- 核心重点：${focuses.joinToString(" / ")}")
        appendLine()
        for (ph in schedule) {
            appendLine("## ${ph.name}（第 ${ph.start}–${ph.end} 天 · ${ph.hours} 小时）")
            appendLine("> ${ph.goal}")
            ph.tasks.forEachIndexed { idx, task ->
                val mark = if (model.plugins.isPlannerChecked(checkKey(ph.id, idx))) "x" else " "
                appendLine("- [$mark] $task")
            }
            appendLine()
        }
    }

    LazyColumn(
        Modifier.fillMaxSize().padding(PageSpace),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            StudyCard {
                Text("备考参数", style = MaterialTheme.typography.titleLarge)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    examKeys.forEach { key ->
                        FilterChip(
                            selected = selectedExam == key,
                            onClick = { selectedExam = key },
                            label = { Text(examsObj.obj(key).str("name").ifBlank { key }) },
                        )
                    }
                }
                Text("距考天数：$days 天", style = MaterialTheme.typography.labelLarge)
                Slider(value = days.toFloat(), onValueChange = { days = it.roundToInt() }, valueRange = 7f..180f)
                Text("每日投入：$dailyMins 分钟", style = MaterialTheme.typography.labelLarge)
                Slider(value = dailyMins.toFloat(), onValueChange = { dailyMins = (it / 10f).roundToInt() * 10 }, valueRange = 30f..240f)
                if (focuses.isNotEmpty()) {
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        focuses.forEach { f -> SuggestionChip(onClick = {}, label = { Text(f) }) }
                    }
                }
                Button(
                    onClick = { copyToClipboard(context, toMarkdown()) { model.messages.tryEmit(it) } },
                    modifier = Modifier.fillMaxWidth(),
                ) { Text("复制 Markdown 计划单") }
            }
        }
        items(schedule, key = { it.id }) { ph ->
            StudyCard {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Text(ph.name, style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
                    Text("第 ${ph.start}–${ph.end} 天 · ${ph.hours}h", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
                }
                Text(ph.goal, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                ph.tasks.forEachIndexed { idx, task ->
                    val key = checkKey(ph.id, idx)
                    val checked = remember(key, checkTick) { model.plugins.isPlannerChecked(key) }
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(
                            checked = checked,
                            onCheckedChange = { on ->
                                model.plugins.setPlannerChecked(key, on)
                                checkTick++
                            },
                        )
                        Text(task, style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun CalculatorPluginView(data: JsonObject) {
    val models = remember(data) { data.rows("models") }
    if (models.isEmpty()) {
        Column(Modifier.fillMaxSize().padding(PageSpace)) { Text("估分模型数据缺失。") }
        return
    }
    var modelId by rememberSaveable { mutableStateOf(models.first().str("id")) }
    val values = remember { mutableStateMapOf<String, Int>() }
    val activeModel = models.find { it.str("id") == modelId } ?: models.first()
    val sections = activeModel.rows("sections")

    fun valueFor(sec: JsonObject): Int {
        val key = "${activeModel.str("id")}:${sec.str("id")}"
        return values[key] ?: sec.num("defaultValue").roundToInt()
    }

    var total = 0.0
    var weakestLabel = ""
    var weakestGap = -1.0
    for (sec in sections) {
        val v = valueFor(sec)
        val w = sec.num("weight", 1.0)
        val sc = v * w
        val mx = sec.num("max") * w
        total += sc
        if (mx - sc > weakestGap) {
            weakestGap = mx - sc
            weakestLabel = sec.str("label")
        }
    }
    val maxTotal = activeModel.num("total", 100.0).coerceAtLeast(1.0)
    val passLine = activeModel.num("passLine", 60.0)
    val targetLine = activeModel.num("targetLine", 75.0)
    val statusText = when {
        total >= targetLine -> "冲刺高分档（超目标 ${String.format(Locale.ROOT, "%.1f", total - targetLine)} 分）"
        total >= passLine -> "已过基准线（距目标差 ${String.format(Locale.ROOT, "%.1f", targetLine - total)} 分）"
        else -> "距基准线 ${passLine.roundToInt()} 还差 ${String.format(Locale.ROOT, "%.1f", passLine - total)} 分"
    }

    LazyColumn(
        Modifier.fillMaxSize().padding(PageSpace),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            StudyCard {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    models.forEach { m ->
                        FilterChip(
                            selected = m.str("id") == activeModel.str("id"),
                            onClick = { modelId = m.str("id") },
                            label = { Text(m.str("name")) },
                        )
                    }
                }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        "${String.format(Locale.ROOT, "%.1f", total)} / ${maxTotal.roundToInt()}",
                        style = MaterialTheme.typography.headlineMedium,
                        color = MaterialTheme.colorScheme.primary,
                        fontFamily = FontFamily.Monospace,
                    )
                    TextButton(onClick = {
                        sections.forEach { sec -> values.remove("${activeModel.str("id")}:${sec.str("id")}") }
                    }) { Text("重置默认") }
                }
                Text(statusText, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary)
                LinearProgressIndicator(
                    progress = { (total / maxTotal).toFloat().coerceIn(0f, 1f) },
                    modifier = Modifier.fillMaxWidth().height(8.dp).clip(RoundedCornerShape(4.dp)),
                )
                if (weakestLabel.isNotBlank()) {
                    Text(
                        "优先提分项：$weakestLabel（当前失分约 ${String.format(Locale.ROOT, "%.1f", weakestGap)} 分）",
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
                Text(activeModel.str("note"), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        items(sections, key = { "${activeModel.str("id")}:${it.str("id")}" }) { sec ->
            val key = "${activeModel.str("id")}:${sec.str("id")}"
            val v = valueFor(sec)
            val maxV = sec.num("max", 10.0).roundToInt().coerceAtLeast(1)
            val w = sec.num("weight", 1.0)
            StudyCard {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Text(sec.str("label"), style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
                    Text(
                        "${String.format(Locale.ROOT, "%.1f", v * w)} / ${String.format(Locale.ROOT, "%.1f", maxV * w)}",
                        style = MaterialTheme.typography.labelMedium,
                        fontFamily = FontFamily.Monospace,
                        color = MaterialTheme.colorScheme.primary,
                    )
                }
                Slider(
                    value = v.toFloat(),
                    onValueChange = { values[key] = it.roundToInt() },
                    valueRange = 0f..maxV.toFloat(),
                )
            }
        }
    }
}
