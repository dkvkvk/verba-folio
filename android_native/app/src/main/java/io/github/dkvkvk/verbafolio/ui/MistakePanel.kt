package io.github.dkvkvk.verbafolio.ui

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.dkvkvk.verbafolio.domain.*

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun MistakePanel(model: FolioModel, uid: String) {
    val archive by model.archive.collectAsStateWithLifecycle()
    val saved = MistakeTags.read(archive.obj("web_records").obj("mistakeTags"), uid)
    val ids = saved?.tags.orEmpty()
    val note = saved?.note.orEmpty()
    var open by rememberSaveable(uid) { mutableStateOf(false) }
    var editing by rememberSaveable(uid) { mutableStateOf(false) }
    val summary = MistakeTags.causes.filter { it.id in ids }.joinToString("、") { it.label }
    TextButton({ open = !open }, Modifier.testTag("causes:$uid")) {
        Text("错因标签 · " + summary.ifBlank { "选 1–3 个" })
    }
    if (!open) return
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        for (cause in MistakeTags.causes) {
            val selected = cause.id in ids
            FilterChip(selected, {
                model.toggleCause(uid, cause.id)
            }, { Text(cause.label) }, enabled = selected || ids.size < 3)
        }
    }
    if (ids.isNotEmpty()) {
        TextButton({ editing = true }) { Text(note.ifBlank { "添加短备注" }) }
        Text("取消最后一个标签会同时清空备注。", style = MaterialTheme.typography.bodySmall)
        if (editing) {
            var value by rememberSaveable(uid, note) { mutableStateOf(note) }
            AlertDialog(onDismissRequest = { editing = false }, title = { Text("短备注") },
                text = { OutlinedTextField(value, { value = it.limitCharacters(120) },
                    label = { Text("最多 120 字") }, maxLines = 4) },
                confirmButton = { TextButton({ model.mistakeNote(uid, value); editing = false }) { Text("保存") } },
                dismissButton = { TextButton({ editing = false }) { Text("取消") } })
        }
    }
}

@Composable
internal fun MistakeStats(counts: List<CauseCount>) {
    StudyCard {
        Text("高频错因分布", style = MaterialTheme.typography.titleMedium)
        if (counts.isEmpty()) {
            Text("在错题下点「错因标签」，找到最值得先练的薄弱点。")
        } else {
            Text("按已标注的 " + counts.first().total + " 道错题计，可多选，合计可超过 100%。")
            counts.forEach { row ->
                Text(row.cause.label + " · " + row.count + " 题 · " + row.percent + "%")
                LinearProgressIndicator(progress = { row.count.toFloat() / row.total }, modifier = Modifier.fillMaxWidth())
            }
            Text("防坑 Top 3", style = MaterialTheme.typography.titleSmall)
            counts.take(3).forEach { Text(it.reminder) }
        }
    }
}
