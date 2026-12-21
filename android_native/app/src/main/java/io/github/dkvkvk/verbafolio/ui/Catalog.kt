package io.github.dkvkvk.verbafolio.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.dkvkvk.verbafolio.data.BANK
import io.github.dkvkvk.verbafolio.domain.*
import kotlinx.serialization.json.JsonObject

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
internal fun Catalog(model: FolioModel) {
    var reading by rememberSaveable { mutableStateOf(false) }
    if (reading) { PersonalReading(model) { reading = false }; return }
    var studio by rememberSaveable { mutableStateOf(false) }
    if (studio) { WritingStudio(model) { studio = false }; return }
    var candidate by remember { mutableStateOf<PaperHeader?>(null) }
    candidate?.let { selected ->
        AlertDialog(onDismissRequest = { candidate = null }, title = { Text("全真模考 · " + selected.title) },
            text = {
                Text(examStages(selected.exam).joinToString(" · ") { (name,t) -> name + " " + t/60 + " 分钟" } +
                    (if (selected.exam != "kaoyan") "。听力仅限一次，请先缓存本卷与录音。" else "。请先缓存原卷，早年卷仅统计收录题目。") +
                    "切至后台仍计时，到时自动交卷。")
            }, confirmButton = { TextButton({ candidate = null; model.hall.open(selected.key) }) { Text("开始模考") } },
            dismissButton = { TextButton({ candidate = null; model.offline.value = true }) { Text("离线管理") } })
    }
    val papers by model.papers.collectAsStateWithLifecycle()
    val exam by model.exam.collectAsStateWithLifecycle()
    val library = model.library
    val jobs by library.transfers.collectAsStateWithLifecycle()
    val available by library.available.collectAsStateWithLifecycle()
    val archive by model.archive.collectAsStateWithLifecycle()
    val hiddenModules by model.plugins.hiddenModules.collectAsStateWithLifecycle()
    val progress by model.paperProgress.collectAsStateWithLifecycle()
    val opening by model.opening.collectAsStateWithLifecycle()
    val failed by model.failedPaper.collectAsStateWithLifecycle()
    val previous by model.lastPaper.collectAsStateWithLifecycle()
    var filter by rememberSaveable(exam) { mutableStateOf("全部") }
    var year by rememberSaveable(exam) { mutableStateOf("") }
    var filtering by rememberSaveable(exam) { mutableStateOf(false) }
    var toolsOpen by remember { mutableStateOf(false) }
    val years = remember(papers) { papers.map { it.title.take(4) }.distinct() }
    val attempted = remember(archive) {
        val records = archive.obj("web_records")
        (records.rows("attempts") + records.rows("compositions")).mapTo(mutableSetOf()) { it.str("paper_key") }
    }
    val groups = papers.filter { row ->
        if (year.isNotEmpty() && row.title.take(4) != year) return@filter false
        val state = progress[row.key]
        when (filter) {
            "已离线" -> row.key in available
            "已完成" -> state?.complete == true
            "进行中" -> state?.complete != true && (state != null || row.key in attempted)
            "未开始" -> state == null && row.key !in attempted
            else -> true
        }
    }.groupBy { it.title.take(4) }
    if (filtering) {
        var selected by rememberSaveable { mutableStateOf(filter) }
        var selectedYear by rememberSaveable { mutableStateOf(year) }
        ModalBottomSheet(
            onDismissRequest = { filtering = false },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        ) {
            Column(Modifier.padding(horizontal = 20.dp)) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text("筛选试卷", Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
                    TextButton({ selected = "全部"; selectedYear = "" }) { Text("重置") }
                }
                LazyColumn(Modifier.weight(1f, fill = false)) {
                    item {
                        Text("学习状态", style = MaterialTheme.typography.titleSmall)
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            for (value in listOf("全部", "进行中", "未开始", "已完成", "已离线")) {
                                FilterChip(selected == value, { selected = value }, { Text(value) })
                            }
                        }
                        Text("年份", style = MaterialTheme.typography.titleSmall, modifier = Modifier.padding(top = 8.dp))
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            for (value in listOf("") + years) {
                                FilterChip(selectedYear == value, { selectedYear = value }, { Text(value.ifEmpty { "各年份" }) })
                            }
                        }
                    }
                }
                Button({
                    year = selectedYear
                    filter = selected
                    filtering = false
                }, Modifier.fillMaxWidth().padding(vertical = 12.dp)) { Text("应用筛选") }
            }
        }
    }
    val job = jobs[BANK]
    val latest = papers.find { it.key == previous }
    BackHandler(opening != null || failed != null) { model.closePaper() }
    Column(Modifier.fillMaxSize().padding(horizontal = 16.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(top = 12.dp)) {
            Text("真题文库", style = MaterialTheme.typography.headlineMedium, modifier = Modifier.weight(1f))
            if ("writing" !in hiddenModules) TextButton({ studio = true }) { Text("写译专项") }
            Box {
                TextButton({ toolsOpen = true }, Modifier.testTag("catalog-tools")) { Text("更多") }
                DropdownMenu(expanded = toolsOpen, onDismissRequest = { toolsOpen = false }) {
                    DropdownMenuItem(text = { Text("离线管理") }, onClick = {
                        toolsOpen = false
                        model.offline.value = true
                    })
                    if ("personal_reading" !in hiddenModules) DropdownMenuItem(
                        text = { Text("快速导入英文短文") },
                        onClick = { toolsOpen = false; reading = true },
                    )
                }
            }
        }
        if (job?.active == true) TextButton({ model.offline.value = true }) { Text(job.message) }
        FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            ExamPicker(exam, model::selectExam)
            val caption = listOf(year, filter.takeUnless { it == "全部" }.orEmpty())
                .filter { it.isNotEmpty() }.joinToString(" · ")
            FilterChip(caption.isNotEmpty(), { filtering = true }, { Text(caption.ifEmpty { "筛选" }) },
                modifier = Modifier.testTag("catalog-filter"))
        }
        if (opening != null) LinearProgressIndicator(Modifier.fillMaxWidth())
        failed?.let { header ->
            StudyCard {
                Text("暂时无法打开这套卷，请检查网络或下载离线题库。")
                Row {
                    TextButton({ model.open(header) }) { Text("重新加载") }
                    TextButton({ model.offline.value = true }) { Text("离线管理") }
                }
            }
        }
        key(exam, filter, year) {
            LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 16.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp)) {
                if (latest != null && filter == "全部" && year.isEmpty()) item {
                    FilledTonalButton(model::resumePaper, Modifier.fillMaxWidth()) { Text("继续 · " + latest.title) }
                }
                if (groups.isEmpty()) item {
                    Text(if (papers.isEmpty()) "正在整理目录…" else "当前筛选下暂无试卷。")
                }
                groups.forEach { (label, rows) ->
                    item { Text(label + " 年", style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(top = 6.dp)) }
                    items(rows, key = PaperHeader::key) { header ->
                        val state = progress[header.key]
                        OutlinedCard(onClick = { model.open(header) }, modifier = Modifier.fillMaxWidth()) {
                            Column(Modifier.padding(horizontal = 14.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text(header.title, style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
                                    TextButton({ candidate = header }) { Text("全真模考") }
                                }
                                val info = listOfNotNull(
                                    when {
                                        state?.complete == true -> "已完成"
                                        state != null -> "已答 ${state.count} 题"
                                        header.key in attempted -> "有练习记录"
                                        else -> "未开始"
                                    },
                                    if (header.audio != null) "含听力" else null,
                                    if (header.key in available) "已离线" else null
                                )
                                Text(info.joinToString("  ·  "), style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                        }
                    }
                }
            }
        }
    }
}
