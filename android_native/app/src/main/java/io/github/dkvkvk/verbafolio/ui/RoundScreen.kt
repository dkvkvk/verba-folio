package io.github.dkvkvk.verbafolio.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.dkvkvk.verbafolio.domain.*
import kotlinx.coroutines.delay
import java.time.LocalDate
import kotlin.math.abs

@Composable
internal fun RoundLauncher(model: FolioModel, modifier: Modifier = Modifier) {
    val preparing by model.rounds.preparing.collectAsStateWithLifecycle()
    val completed by model.rounds.completed.collectAsStateWithLifecycle()
    val day by produceState(LocalDate.now()) {
        while (true) { delay(60_000); value = LocalDate.now() }
    }
    Card(
        modifier = modifier,
        shape = RoundedCornerShape(18.dp),
        border = BorderStroke(1.5.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.42f)),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
    ) {
        Column(Modifier.fillMaxWidth().padding(18.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("今日智能一轮", style = MaterialTheme.typography.titleLarge)
                Surface(
                    shape = RoundedCornerShape(10.dp),
                    color = MaterialTheme.colorScheme.secondaryContainer,
                ) {
                    Text(
                        "每日推荐节奏",
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSecondaryContainer,
                    )
                }
            }
            Text(
                if (preparing) "正在安排本机练习…" else "词卡温故 → 错题小练 → 写译或阅读 · 按时间自动编排",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf(10, 15, 20).forEach { minutes ->
                    val btnModifier = Modifier.weight(1f).testTag("round-$minutes")
                    val padding = PaddingValues(horizontal = 4.dp, vertical = 12.dp)
                    if (minutes == 15) {
                        Button({ model.rounds.start(minutes) }, btnModifier, enabled = !preparing, contentPadding = padding) {
                            Text("$minutes 分钟")
                        }
                    } else {
                        FilledTonalButton({ model.rounds.start(minutes) }, btnModifier, enabled = !preparing, contentPadding = padding) {
                            Text("$minutes 分钟")
                        }
                    }
                }
            }
            if (completed.first == day.toString()) {
                Text("本轮已完成 · " + completed.second, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
            }
        }
    }
}

@Composable
internal fun RoundScreen(model: FolioModel, run: RoundRun) {
    val controller = model.rounds
    val plan = run.plan
    var leaving by rememberSaveable { mutableStateOf(false) }
    fun exit() {
        if (!run.busy) {
            if (run.step == RoundStep.Summary) controller.leave(run) else leaving = true
        }
    }
    BackHandler { exit() }
    if (leaving) AlertDialog(onDismissRequest = { leaving = false },
        title = { Text("结束本轮？") }, text = { Text("已完成的练习和草稿会保留，本轮不会记为完成。") },
        confirmButton = { TextButton({ leaving = false; controller.leave(run) }) { Text("结束本轮") } },
        dismissButton = { TextButton({ leaving = false }) { Text("继续学习") } })
    val totalSteps = 1 + listOf(plan.cards.isNotEmpty(), plan.mistakes.isNotEmpty()).count { it }
    val step = when (run.step) {
        RoundStep.Words, RoundStep.WordsDone -> 1
        RoundStep.Mistakes, RoundStep.MistakesDone -> totalSteps - 1
        else -> totalSteps
    }
    Column(Modifier.fillMaxSize().padding(horizontal = 16.dp, vertical = 8.dp),
        horizontalAlignment = Alignment.CenterHorizontally) {
        Row(Modifier.widthIn(max = 760.dp).fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text("今日智能一轮 · ${plan.minutes} 分钟", Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
            if (run.step != RoundStep.Summary) TextButton(::exit, enabled = !run.busy) { Text("退出") }
        }
        LinearProgressIndicator({ step.toFloat() / totalSteps }, Modifier.widthIn(max = 760.dp).fillMaxWidth().padding(vertical = 8.dp))
        key(run.step, run.reviewed, run.retryIndex, run.index) {
            Column(Modifier.widthIn(max = 760.dp).fillMaxWidth().weight(1f).verticalScroll(rememberScrollState())
                .padding(vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                if (run.step != RoundStep.Summary) Text("第 $step / $totalSteps 步", color = MaterialTheme.colorScheme.primary)
                if (run.step == RoundStep.WordsDone || run.step == RoundStep.Focus && run.reviewed == 0) {
                    if (plan.mistakes.isEmpty()) Text("暂无可在本机重练的错题，直接进入主练。")
                }
                when (run.step) {
                    RoundStep.Words -> RoundWord(model, run)
                    RoundStep.WordsDone -> {
                        Heading("已温故 ${run.reviewed} 词", if (plan.mistakes.isEmpty()) "接下来 · 主练" else "接下来 · 错题小练")
                        Button(run::moveOn, Modifier.fillMaxWidth()) { Text("继续下一项") }
                    }
                    RoundStep.Mistakes -> {
                        val item = plan.mistakes[run.retryIndex]
                        val pulse = touchPulse(model)
                        Heading("错题小练 · ${run.retryIndex + 1} / ${plan.mistakes.size}",
                            if (plan.cause.isEmpty()) "久未复习优先" else "高频错因 · " + plan.cause)
                        Text(item.title)
                        if (item.context.isNotBlank()) {
                            var expanded by rememberSaveable { mutableStateOf(false) }
                            TextButton({ expanded = !expanded }) { Text(if (expanded) "收起原文" else "查看原文") }
                            if (expanded) Text(item.context)
                        }
                        RoundOptions(item.question, "", !run.busy) { pulse(); controller.retry(run, it) }
                    }
                    RoundStep.MistakesDone -> {
                        Heading("错题小练已完成", "答对 ${run.correct} / ${run.answered} 题")
                        for (item in plan.mistakes) {
                            val q = item.question
                            if (run.retries[q.uid] != q.answer) StudyCard {
                                Text("第 ${q.number} 题 · 选择 ${run.retries[q.uid]} · 正解 ${q.answer}")
                                if (q.explanation.isNotBlank()) Text(q.explanation)
                                MistakePanel(model, q.uid)
                            }
                        }
                        Button(run::moveOn, Modifier.fillMaxWidth()) { Text("继续下一项") }
                    }
                    RoundStep.Focus -> RoundFocusTask(model, run)
                    RoundStep.Summary -> {
                        Heading("本轮小结", "本轮已完成")
                        StudyCard { Text(run.summary, style = MaterialTheme.typography.titleMedium) }
                        Button(::exit, Modifier.fillMaxWidth(), enabled = !run.busy) { Text("返回今日日课") }
                    }
                }
            }
        }
    }
}

@Composable
private fun RoundWord(model: FolioModel, run: RoundRun) {
    val cards = run.plan.cards
    val card = cards[run.reviewed]
    var revealed by rememberSaveable { mutableStateOf(false) }
    val pulse = touchPulse(model)
    fun flip() { pulse(); revealed = true }
    fun rate(known: Boolean) { pulse(); model.rounds.rate(run, known) }
    val swipe = Modifier.pointerInput(revealed, run.busy) {
        var distance = 0f
        detectHorizontalDragGestures(onDragStart = { distance = 0f }, onDragEnd = {
            if (!run.busy && abs(distance) >= 70.dp.toPx()) {
                if (!revealed) flip() else rate(distance > 0)
            }
        }) { _, dx -> distance += dx }
    }
    Heading((card.chunk?.label ?: "到期词卡") + " · ${run.reviewed + 1} / ${cards.size}")
    StudyCard(swipe) {
        Text(card.word.term, style = MaterialTheme.typography.headlineMedium)
        if (!revealed) Button(::flip, Modifier.fillMaxWidth()) { Text("翻看释义") }
        else {
            Text(card.word.meaning.ifBlank { "暂无释义" })
            card.chunk?.let { Text(it.example) }
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                OutlinedButton({ rate(false) }, Modifier.weight(1f), enabled = !run.busy) { Text("还不熟") }
                Button({ rate(true) }, Modifier.weight(1f), enabled = !run.busy) { Text("记得") }
            }
            Text("左滑还不熟，右滑记得", style = MaterialTheme.typography.labelMedium)
        }
    }
}

@Composable
private fun RoundOptions(q: Question, selected: String, enabled: Boolean, choose: (String) -> Unit) {
    Text("${q.number}. ${q.stem}", style = MaterialTheme.typography.titleMedium)
    for (option in q.options) OutlinedButton({ choose(option.key) },
        Modifier.fillMaxWidth().testTag("round-option-" + option.key), enabled = enabled) {
        Text((if (option.key == selected) "✓ " else "") + option.key + ". " + option.label, Modifier.fillMaxWidth())
    }
}

@Composable
private fun RoundFocusTask(model: FolioModel, run: RoundRun) {
    val pulse = touchPulse(model)
    val keyboard = LocalFocusManager.current
    fun complete() { keyboard.clearFocus(); pulse(); model.rounds.finish(run) }
    when (val task = run.plan.focus) {
        is RoundFocus.Draft -> {
            Heading(if (task.record.str("type") == "writing") "续写作文" else "续写译稿")
            Text(task.prompt.ifBlank { "本机暂无原题，可继续编辑已同步的草稿。" })
            OutlinedTextField(run.draft, { model.rounds.editDraft(run, it) },
                Modifier.fillMaxWidth().testTag("round-draft"), enabled = !run.busy,
                minLines = 5, maxLines = 12, label = { Text("我的习作") })
            Text("自动保存草稿", style = MaterialTheme.typography.labelMedium)
            Button(::complete, Modifier.fillMaxWidth(), enabled = !run.busy && run.draft.isNotBlank()) { Text("完成练习") }
        }
        is RoundFocus.ReadingText -> {
            Heading("推荐阅读", task.title)
            Text(task.body, style = MaterialTheme.typography.bodyLarge)
            Button(::complete, Modifier.fillMaxWidth(), enabled = !run.busy) { Text("完成阅读") }
        }
        is RoundFocus.PracticePart -> {
            val part = task.part
            val q = part.items[run.index]
            val title = if (part.items.any { !task.answers[it.uid].isNullOrBlank() }) "继续阅读" else "推荐阅读"
            Heading("$title · ${run.index + 1} / ${part.items.size}", task.paper.header.title)
            var open by rememberSaveable { mutableStateOf(run.index == 0) }
            TextButton({ open = !open }) { Text(if (open) "收起原文" else "查看原文") }
            if (open) for (passage in part.passages) {
                Text(passage.text)
                passage.images.forEach { PaperImage(model, it, null) }
            }
            q.images.forEach { PaperImage(model, it, null) }
            RoundOptions(q, run.answers[q.uid].orEmpty(), !run.busy) { model.rounds.choose(run, q, it) }
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                if (run.index > 0) OutlinedButton({ run.index-- }, enabled = !run.busy) { Text("上一题") }
                val missing = part.items.indexOfFirst { run.answers[it.uid].isNullOrBlank() }
                if (missing < 0) Button(::complete, enabled = !run.busy) { Text("提交判分") }
                else Button({ run.index = missing }, enabled = !run.busy && missing != run.index) { Text("下一题") }
            }
        }
    }
}
