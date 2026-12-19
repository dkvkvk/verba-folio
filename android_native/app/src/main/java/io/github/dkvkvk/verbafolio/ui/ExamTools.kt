package io.github.dkvkvk.verbafolio.ui

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import io.github.dkvkvk.verbafolio.data.*
import io.github.dkvkvk.verbafolio.domain.*
import kotlinx.coroutines.*
import kotlinx.serialization.json.JsonObject

@Composable
internal fun ExamFrequency(model: FolioModel, snapshot: JsonObject, close: () -> Unit) {
    var exam by rememberSaveable { mutableStateOf(model.exam.value) }
    var years by rememberSaveable { mutableIntStateOf(0) }
    var minimum by rememberSaveable { mutableStateOf("1") }
    var unknown by rememberSaveable { mutableStateOf(true) }
    var limit by rememberSaveable { mutableIntStateOf(50) }
    var status by remember { mutableStateOf("") }
    val rows by produceState<List<ExamTerm>?>(null,exam,years,minimum,unknown,snapshot) {
        value = null
        try {
            value = withContext(Dispatchers.Default) {
                frequency(model.examAssets.terms.getValue(exam), snapshot.rows("vocabulary"), years,
                    minimum.toIntOrNull() ?: 1, unknown, study = snapshot.obj("vocab_study"))
            }
        } catch (error: CancellationException) { throw error }
        catch (_: Exception) { status = "词频索引读取失败"; value = emptyList() }
    }
    val current = rows.orEmpty()
    LazyColumn(Modifier.fillMaxWidth().testTag("frequency-list"), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        item {
            Text("真题高频词",style = MaterialTheme.typography.titleLarge)
            ExamPicker(exam) { exam=it }
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                for (n in listOf(0,3,5)) FilterChip(years==n,{years=n},{Text(if (n==0) "全部年份" else "近 $n 年")})
            }
            OutlinedTextField(minimum, { if (it.length <= 4 && it.all(Char::isDigit)) minimum=it },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), singleLine = true, label={Text("最低考频")})
            Row {
                Checkbox(unknown,{unknown=it})
                Text("仅看我未掌握的词", Modifier.padding(top=12.dp))
            }
            Row(horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                for (n in listOf(50,100,200)) FilterChip(limit==n,{limit=n},{Text("Top $n")})
            }
            if (rows == null) LinearProgressIndicator(Modifier.fillMaxWidth())
            else Text(status.ifBlank { "符合条件 "+current.size+" 词" })
            Button({ model.buildDeck(exam,current.take(limit)); close() },enabled=current.isNotEmpty(),
                modifier = Modifier.testTag("generate-deck")) { Text("生成专属高频词书") }
            TextButton({ model.collectDeck(current.take(limit)); status = "正在收入生词本"; close() },
                enabled=current.isNotEmpty()) { Text("批量收入生词本") }
        }
        items(current,key=ExamTerm::term) { row ->
            HorizontalDivider()
            Text(row.term+"    "+row.usphone+"    考过 "+row.count+" 次", style=MaterialTheme.typography.titleMedium)
            Text(row.meaning)
            Text(row.example)
            Text(row.paper_key+" · "+row.years.keys.sortedDescending().joinToString(" · "),style = MaterialTheme.typography.bodySmall)
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ExamExportPanel(model: FolioModel, archive: JsonObject, anki: Boolean = false) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var status by remember { mutableStateOf("") }
    var exam by rememberSaveable { mutableStateOf(model.exam.value) }
    var days by rememberSaveable { mutableIntStateOf(0) }
    var solutions by rememberSaveable { mutableStateOf(false) }
    val choices = if (anki) mapOf("example" to "真题原句","frequency" to "考频标签","note" to "个人笔记")
        else mapOf("wrong" to "待攻克错题","highlights" to "长难句与札记","words" to "生词与高频词","writing" to "写译高分稿（≥10）")
    var selected by remember(anki) { mutableStateOf(choices.keys.toSet()) }
    fun export(format: String) {
        if (busy) return
        busy = true
        status = "正在本机排版…"
        val category = exam
        val modules = selected
        val period = days
        val answers = solutions
        scope.launch {
            try {
                val file = withContext(Dispatchers.IO) {
                    val terms = if ("example" in modules || "frequency" in modules || "words" in modules) model.examAssets.terms.getValue(category) else emptyList()
                    if (anki) {
                        check(archive.obj("snapshot").rows("vocabulary").isNotEmpty()) { "请先将单词收入个人词本。" }
                        val text = ankiTsv(archive,terms,choices.keys.filter { it in modules })
                        exportFile(context,format) { it.write(text.encodeToByteArray()) }
                    } else {
                        val tasks = if ("writing" in modules) model.examAssets.tasks else emptyMap()
                        val pages = booklet(archive,terms,category,period,modules,answers,tasks) { key ->
                            runCatching { model.repository.open(key,localOnly=true) }.getOrNull()
                        }
                        check(pages.isNotEmpty()) { "当前范围没有可导出内容，请调整日期或模块。" }
                        exportFile(context,format) {
                            if (format=="pdf") writeBooklet(it,pages) else it.write(bookletMarkdown(pages).encodeToByteArray())
                        }
                    }
                }
                shareExam(context,file)
                status = "已生成本地文件"
            } catch (error: CancellationException) { throw error }
            catch (error: Exception) { status = error.message ?: "导出失败，请检查存储空间。" }
            finally { busy=false }
        }
    }
    StudyCard {
        Text(if (anki) "Anki TSV · 个人词本" else "考前速记册",style=MaterialTheme.typography.titleMedium)
        ExamPicker(exam) { exam=it }
        if (!anki) {
            Row(horizontalArrangement=Arrangement.spacedBy(6.dp)) {
                for (d in listOf(0,7,30)) FilterChip(days==d,{days=d},{Text(if(d==0) "全部" else "近 $d 天")})
            }
            Row(Modifier.horizontalScroll(rememberScrollState()),horizontalArrangement=Arrangement.spacedBy(6.dp)) {
                FilterChip(!solutions,{solutions=false},{Text("无答案刷题版")})
                FilterChip(solutions,{solutions=true},{Text("带解析复盘版")})
            }
        }
        for ((id,title) in choices) Row {
            Checkbox(id in selected,{selected=if (it) selected+id else selected-id})
            Text(title,Modifier.padding(top=12.dp))
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            if (anki) Button({export("tsv")},enabled=!busy) { Text("分享 TSV") }
            else {
                Button({export("pdf")},enabled=!busy && selected.isNotEmpty()) { Text("分享 PDF") }
                OutlinedButton({export("md")},enabled=!busy && selected.isNotEmpty()) { Text("分享 Markdown") }
            }
        }
        if (status.isNotBlank()) Text(status)
    }
}
