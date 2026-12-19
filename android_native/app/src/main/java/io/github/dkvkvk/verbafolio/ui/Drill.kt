package io.github.dkvkvk.verbafolio.ui

import android.content.Intent
import android.os.SystemClock
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.dkvkvk.verbafolio.domain.*
import kotlinx.coroutines.*
import kotlinx.serialization.json.JsonObject
import java.time.LocalDate

internal class DrillRound(val rows: List<DrillItem>, minutes: Int) {
    var index by mutableIntStateOf(0)
    var submitted by mutableStateOf(false)
    var saving by mutableStateOf(false)
    val answers = mutableStateMapOf<String, String>()
    val times = rows.associate { sectionName(it.question.uid) to 0L }.toMutableMap()
    private var since = SystemClock.elapsedRealtime()
    val deadline = if (minutes == 0) null else since + minutes * 60000L
    fun move(to: Int) {
        val now = minOf(SystemClock.elapsedRealtime(), deadline ?: Long.MAX_VALUE)
        val section = sectionName(rows[index].question.uid)
        times[section] = times.getValue(section) + now - since
        since = now
        index = to
    }
}

@Composable
private fun Choices(options: List<String>, selected: Set<String>, choose: (String) -> Unit) {
    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        options.forEach { name -> FilterChip(name in selected, { choose(name) }, { Text(name) }) }
    }
}

@Composable
internal fun DrillSetup(model: FolioModel) {
    var exam by remember { mutableStateOf("全部") }
    var types by remember { mutableStateOf(setOf<String>()) }
    var cause by remember { mutableStateOf("全部错因") }
    var strategy by remember { mutableStateOf("高频错题优先") }
    var count by remember { mutableStateOf("10 题") }
    var time by remember { mutableStateOf("不限时") }
    val exams = mapOf("全部" to "", "四级" to "cet4", "六级" to "cet6", "考研" to "kaoyan")
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf("") }
    StudyCard {
        Choices(exams.keys.toList(), setOf(exam)) { exam = it }
        Choices(listOf("全部客观题", "听力", "选词填空", "完形填空", "段落匹配", "阅读新题型", "仔细阅读"),
            types.ifEmpty { setOf("全部客观题") }) { types = when (it) {
                "全部客观题" -> emptySet()
                in types -> types - it
                else -> types + it
            } }
        Choices(listOf("高频错题优先", "久未复习优先", "仅待攻克错题"), setOf(strategy)) { strategy = it }
        Choices(listOf("全部错因") + MistakeTags.causes.map(Cause::label), setOf(cause)) { cause = it }
        Choices(listOf("5 题", "10 题", "15 题", "20 题", "全部符合"), setOf(count)) { count = it }
        Choices(listOf("不限时", "10 分钟", "20 分钟"), setOf(time)) { time = it }
        if (message.isNotBlank()) Text(message)
        Button({
            busy = true
            val source = model.archive.value
            val filter = exams.getValue(exam)
            val selected = types
            val order = strategy
            val size = count.substringBefore(" ").toIntOrNull() ?: Int.MAX_VALUE
            val tag = MistakeTags.causes.find { it.label == cause }?.id.orEmpty()
            val minutes = time.substringBefore(" ").toIntOrNull() ?: 0
            scope.launch {
                val rows = withContext(Dispatchers.IO) {
                    selectDrill(source, filter, selected, order, size, { model.repository.header(it)?.exam }, tag) {
                        ensureActive()
                        runCatching { model.repository.open(it, localOnly = true) }.getOrNull()
                    }
                }
                busy = false
                if (rows.isEmpty()) message = "没有符合条件的本地错题。请放宽筛选，或先在离线管理下载题库。"
                else model.startDrill(DrillRound(rows, minutes))
            }
        }, enabled = !busy) { Text(if (busy) "正在组卷…" else "开始小测") }
    }
}

@Composable
internal fun DrillScreen(model: FolioModel, round: DrillRound) {
    val pulse = touchPulse(model)
    val row = round.rows[round.index]
    val q = row.question
    val elapsed by produceState(SystemClock.elapsedRealtime(), round) {
        val deadline = round.deadline ?: return@produceState
        while (!round.submitted) {
            value = SystemClock.elapsedRealtime()
            if (value >= deadline) { model.submitDrill(round); break }
            delay(250)
        }
    }
    var leave by remember { mutableStateOf(false) }
    fun exit() { if (round.submitted) model.endDrill() else leave = true }
    BackHandler { exit() }
    if (leave && !round.submitted) AlertDialog(onDismissRequest = { leave = false }, title = { Text("放弃本次小测？") },
        confirmButton = { TextButton(model::endDrill, enabled = !round.saving) { Text("放弃") } },
        dismissButton = { TextButton({ leave = false }) { Text("继续") } })
    Column(Modifier.fillMaxSize().padding(16.dp)) {
        Row {
            Text("智能错题组卷", Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
            TextButton({ exit() }) { Text("返回复习") }
        }
        if (round.submitted) {
            val grade = Practice.grade(round.rows.map { it.question }, round.answers)
            val won = round.rows.count { !it.source.mastered && round.answers[it.question.uid] == it.question.answer }
            Heading("正确率 ${grade.percentage}% · 攻克 $won 题",
                round.times.entries.joinToString(" · ") { "${it.key} ${it.value / 1000} 秒" })
        } else {
            val left = round.deadline?.let { (it - elapsed + 999).coerceAtLeast(0) / 1000 }
            Text("已答 ${round.answers.size} / ${round.rows.size}  ·  " +
                (left?.let { "%02d:%02d".format(it / 60, it % 60) } ?: "不限时"))
        }
        val numbers = round.rows.mapIndexed { i, item -> "${i+1}" + if (item.question.uid in round.answers) " ✓" else "" }
        Choices(numbers, setOf(numbers[round.index])) { round.move(numbers.indexOf(it)) }
        key(round.index, round.submitted) {
            Column(Modifier.weight(1f).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("${row.title} · ${row.source.label} · 第 ${q.number} 题")
                Text(q.stem)
                var show by remember { mutableStateOf(false) }
                if (row.context.isNotBlank()) TextButton({ show = !show }) { Text(if (show) "收起原文" else "查看原卷上下文") }
                if (show) Text(row.context)
                q.options.forEach { option ->
                    OutlinedButton({
                        if (round.deadline != null && SystemClock.elapsedRealtime() >= round.deadline) model.submitDrill(round)
                        else round.answers[q.uid] = option.key
                    }, Modifier.fillMaxWidth(),
                        enabled = !round.submitted && !round.saving) {
                        Text((if (round.answers[q.uid] == option.key) "✓ " else "") + option.key + ". " + option.label)
                    }
                }
                if (round.submitted) {
                    Text("作答 ${round.answers[q.uid] ?: "未答"} · 正确答案 ${q.answer}\n${q.explanation.ifBlank { "原卷未提供解析" }}")
                    if (round.answers[q.uid] != q.answer) MistakePanel(model, q.uid)
                    VideoGuide(model, VideoTarget(row.source.key, row.title, row.sectionId,
                        row.source.label, q.uid, q.number.toString()))
                }
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (round.index < round.rows.lastIndex) OutlinedButton({ round.move(round.index + 1) }) { Text("下一题") }
            if (!round.submitted) Button({ pulse(); model.submitDrill(round) }, enabled = !round.saving) { Text("交卷") }
        }
    }
}

@Composable
internal fun ActivityCalendar(archive: JsonObject) {
    val today = LocalDate.now()
    val days = remember(archive, today) { activityDays(archive, today) }
    val context = LocalContext.current
    var selected by remember(days) { mutableStateOf(days.last()) }
    StudyCard {
        Text("近 90 天研习 · ${days.first().date} 起（浅 → 深）")
        val colors = listOf(0xffe9e6da, 0xffc2d1b5, 0xff87a78b, 0xff426a58)
        val offset = days.first().date.dayOfWeek.value - 1
        val weeks = (days.size + offset + 6) / 7
        repeat(7) { weekday ->
            Row {
                Text("一二三四五六日"[weekday].toString(), style = MaterialTheme.typography.labelSmall)
                repeat(weeks) { week ->
                    val d = days.getOrNull(week * 7 + weekday - offset)
                    val cell = Modifier.weight(1f).height(24.dp).padding(1.dp)
                    if (d == null) Spacer(cell) else Box(cell.background(Color(colors[d.level]))
                        .then(if (d == selected) Modifier.border(2.dp, MaterialTheme.colorScheme.primary) else Modifier)
                        .semantics { contentDescription = d.detail }.clickable { selected = d })
                }
            }
        }
        Text(selected.detail)
        Button({
            val intent = Intent(Intent.ACTION_SEND).setType("text/markdown").putExtra(Intent.EXTRA_TEXT, weeklyMarkdown(days, MistakeTags.counts(archive)))
            context.startActivity(Intent.createChooser(intent, "分享备考周报"))
        }) { Text("分享备考周报") }
    }
}
