package io.github.dkvkvk.verbafolio.ui

import androidx.core.content.edit

import android.Manifest
import android.os.Build
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.dkvkvk.verbafolio.data.*
import java.util.Locale
import kotlinx.coroutines.launch

internal fun sizeLabel(bytes: Long) = when {
    bytes in 1L..1023L -> "$bytes B"
    bytes < 1024 * 1024 -> "${bytes / 1024} KiB"
    bytes < 1024L * 1024 * 1024 -> String.format(Locale.ROOT, "%.1f MiB", bytes / 1048576.0)
    else -> String.format(Locale.ROOT, "%.1f GiB", bytes / 1073741824.0)
}

@Composable
private fun SpacePreview(rows: List<Resource>, free: Long?) {
    val plan = remember(rows) { rows.offlinePlan() }
    val missing = plan.shortage(free)
    val summary = when {
        plan.download == null || plan.space == null -> "部分大小未知，下载时再核对空间。"
        plan.download == 0L && plan.space == 0L -> "已有完整文件，校验通过后即可离线安装。"
        plan.download == 0L -> "已有完整文件，校验后安装需 " + sizeLabel(plan.space)
        rows.all { it.id.startsWith("book:") } -> "预计下载并保存 " + sizeLabel(plan.space) + "（按词书原始大小估算）"
        else -> "还需下载 " + sizeLabel(plan.download) + " · 共需空间 " + sizeLabel(plan.space)
    }
    Text(summary, style = MaterialTheme.typography.bodySmall)
    if (missing > 0) Text("还差约 " + sizeLabel(missing) + "，请减少选择或清理后重试。",
        color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
    else if (rows.any { it.partial > 0 && it.remaining != 0L }) {
        Text("按断点续传估算；若需整包重下，会先复查空间。", style = MaterialTheme.typography.bodySmall)
    }
}

@Composable
internal fun OfflinePage(model: FolioModel) {
    val library = model.library
    val scope = rememberCoroutineScope()
    val free by library.freeBytes.collectAsStateWithLifecycle()
    val resources by library.resources.collectAsStateWithLifecycle()
    val jobs by library.transfers.collectAsStateWithLifecycle()
    val singles by library.singlesSize.collectAsStateWithLifecycle()
    val voices by library.voiceSize.collectAsStateWithLifecycle()
    var tab by rememberSaveable { mutableIntStateOf(0) }
    var selection by rememberSaveable { mutableStateOf(listOf<String>()) }
    var wifi by rememberSaveable { mutableStateOf(model.prefs.getBoolean("wifi-only", true)) }
    var year by rememberSaveable { mutableStateOf("") }
    var remove by remember { mutableStateOf(emptySet<String>()) }
    val notifications = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {}
    val import = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { it?.let(library::import) }
    val shown = remember(resources, tab, year) {
        resources.filter { when (tab) {
            0 -> it.id == BANK
            1 -> it.id.startsWith("book:")
            else -> it.id.endsWith(".m4a") && it.id.contains(year)
        } }
    }
    val selected = shown.filter { it.id in selection && !it.ready && jobs[it.id]?.active != true }
    val active = shown.filter { jobs[it.id]?.active == true }
    val unfinished = shown.filter { !it.ready && jobs[it.id]?.active != true &&
        (it.partial > 0 || jobs[it.id]?.state in setOf(androidx.work.WorkInfo.State.CANCELLED, androidx.work.WorkInfo.State.FAILED)) }
    fun download(rows: List<Resource>) {
        scope.launch {
            val ids = rows.mapTo(mutableSetOf(), Resource::id)
            if (!library.download(ids, wifi && ids.size > 1)) return@launch
            selection = selection.filterNot(ids::contains)
            if (Build.VERSION.SDK_INT >= 33 && !model.prefs.getBoolean("asked-transfer-notifications", false)) {
                model.prefs.edit { putBoolean("asked-transfer-notifications", true) }
                notifications.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
    }
    fun back() { model.offline.value = false }
    BackHandler { back() }
    LaunchedEffect(Unit) { library.refresh() }
    Column(Modifier.fillMaxSize().padding(horizontal = 16.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            TextButton(::back) { Text("返回") }
            Text("离线管理", style = MaterialTheme.typography.titleLarge)
            Spacer(Modifier.weight(1f))
            Text("已用 " + sizeLabel(resources.sumOf(Resource::occupied) + singles + voices),
                style = MaterialTheme.typography.labelMedium)
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(free?.let { "本机可用 " + sizeLabel(it) } ?: "可用空间未知，保存时再检查。",
                modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
            TextButton(library::refresh) { Text("刷新空间") }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            listOf("真题", "词书", "听力").forEachIndexed { i, label ->
                FilterChip(tab == i, { tab = i; selection = emptyList() }, { Text(label) })
            }
        }
        if (tab == 2) androidx.compose.foundation.lazy.LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            val years = resources.filter { it.id.endsWith(".m4a") }.map { it.id.substringAfter('-').take(4) }.distinct()
            items(listOf("") + years, key = { "year:$it" }) { item ->
                FilterChip(year == item, { year = item; selection = emptyList() }, { Text(item.ifEmpty { "全部" }) })
            }
        }
        if (tab != 0) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                val keys = shown.filter { !it.ready && jobs[it.id]?.active != true }.map(Resource::id)
                TextButton({ selection = if (selection.isEmpty()) keys else emptyList() }) {
                    Text(if (selection.isEmpty()) "全选" else "取消选择")
                }
                Spacer(Modifier.weight(1f))
                Text("批量仅用非计费网络", modifier = Modifier.padding(end = 6.dp), style = MaterialTheme.typography.labelMedium)
                Switch(wifi, { wifi = it; model.prefs.edit { putBoolean("wifi-only", it) } })
            }
        }
        if (tab != 0 && (active.isNotEmpty() || unfinished.isNotEmpty())) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text("已离线 ${shown.count(Resource::ready)} / ${shown.size}", modifier = Modifier.weight(1f),
                    style = MaterialTheme.typography.labelMedium)
                if (active.isNotEmpty()) TextButton({ active.forEach { library.pause(it.id) } }) { Text("暂停 ${active.size} 项") }
                if (unfinished.isNotEmpty()) TextButton({ download(unfinished) }) { Text("重试 ${unfinished.size} 项") }
            }
        }
        LazyColumn(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(10.dp), contentPadding = PaddingValues(vertical = 8.dp)) {
            if (shown.isEmpty()) item { Text("暂无匹配的素材，请切换分类或年份。") }
            else if (shown.none { it.ready || it.partial > 0 } && active.isEmpty()) item {
                Text("还未离线。连接 Wi-Fi 后点下载，完成后即可断网练习。", style = MaterialTheme.typography.bodyMedium)
            }
            items(shown, key = Resource::id) { row ->
                val job = jobs[row.id]
                val running = job?.active == true
                StudyCard {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        if (tab != 0 && !row.ready && !running) Checkbox(row.id in selection, {
                            selection = if (it) selection + row.id else selection - row.id
                        })
                        Column(Modifier.weight(1f)) {
                            Text(row.title, style = MaterialTheme.typography.titleMedium)
                            Text(when {
                                row.ready -> "已下载 · " + sizeLabel(row.installed)
                                !running && row.remaining == null -> "大小未知，下载时核对"
                                !running && row.partial > 0 -> if (row.remaining == 0L) "已下载，待校验" else
                                    "已保存 " + sizeLabel(row.partial) + " · 还需 " + sizeLabel(checkNotNull(row.remaining))
                                job != null && job.state != androidx.work.WorkInfo.State.SUCCEEDED ->
                                    job.message + if (job.percent >= 0) " · ${job.percent}%" else ""
                                row.id == BANK -> "168 套试卷和题图"
                                else -> "约 " + sizeLabel(row.bytes)
                            }, style = MaterialTheme.typography.bodySmall)
                        }
                        when {
                            running -> TextButton({ library.pause(row.id) }) { Text("暂停") }
                            row.ready -> TextButton({ remove = setOf(row.id) }) { Text("清理") }
                            else -> Button({ download(listOf(row)) }) {
                                Text(when {
                                    row.remaining == 0L -> "安装"
                                    row.partial > 0 || job?.state == androidx.work.WorkInfo.State.CANCELLED -> "继续"
                                    job?.state == androidx.work.WorkInfo.State.FAILED -> "重试"
                                    else -> "下载"
                                })
                            }
                        }
                    }
                    if (running) {
                        if (job!!.percent >= 0) LinearProgressIndicator(progress = { job.percent / 100f }, Modifier.fillMaxWidth())
                        else LinearProgressIndicator(Modifier.fillMaxWidth())
                    }
                    if (!row.ready && row.partial > 0 && job?.state == androidx.work.WorkInfo.State.FAILED) {
                        Text(job.message, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                    }
                    if (!row.ready && row.partial > 0 && !running) {
                        TextButton({ remove = setOf(row.id) }) { Text("清理未完成的文件") }
                    }
                    if (row.id == BANK && !row.ready) {
                        if (!running) SpacePreview(listOf(row), free)
                        Text("空间需求含 " + sizeLabel(BankArchive.MIN_SPACE) + " 解压预留。本地导入无需下载。")
                        TextButton({ import.launch(arrayOf("application/zip", "application/octet-stream", "application/x-zip-compressed")) },
                            enabled = !running) { Text("从本地导入真题包") }
                    }
                }
            }
            if (tab == 0) item {
                StudyCard {
                    Text("自动缓存", style = MaterialTheme.typography.titleMedium)
                    TextButton({ remove = setOf("singles") }, enabled = singles > 0) { Text("清理单卷与题图 · " + sizeLabel(singles)) }
                    TextButton({ remove = setOf("voices") }, enabled = voices > 0) { Text("清理单词发音 · " + sizeLabel(voices)) }
                }
            }
            if (tab != 0 && shown.any { it.ready }) item {
                TextButton({ remove = shown.filter { it.ready }.mapTo(mutableSetOf(), Resource::id) }) { Text("清理当前列表已下载素材") }
            }
        }
        if (selected.isNotEmpty()) {
            SpacePreview(selected, free)
            Button({ download(selected) }, Modifier.fillMaxWidth().padding(vertical = 8.dp)) {
                Text(if (selected.all { it.remaining == 0L }) "安装 ${selected.size} 项" else "下载 ${selected.size} 项")
            }
        }
    }
    if (remove.isNotEmpty()) AlertDialog(onDismissRequest = { remove = emptySet() },
        title = { Text("清理所选离线素材？") }, text = { Text("清理后需要重新下载才可离线使用。学习记录、笔记和草稿会保留。") },
        confirmButton = { TextButton({ library.clear(remove); remove = emptySet() }) { Text("清理") } },
        dismissButton = { TextButton({ remove = emptySet() }) { Text("取消") } })
}
