package io.github.dkvkvk.verbafolio.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.dkvkvk.verbafolio.domain.*
import kotlinx.coroutines.delay
import kotlinx.serialization.json.*
import java.time.Instant
import java.time.ZoneId

private fun examTime(seconds: Int) = (seconds / 60).toString() + ":" + (seconds % 60).toString().padStart(2,'0')

@Composable
internal fun ExamRoom(model: FolioModel, view: SessionView) {
    val controller = model.hall
    val pulse = touchPulse(model)
    val result = view.report
    if (result != null) {
        BackHandler { controller.leave() }
        Report(model, result, view.paper)
        return
    }
    val state = view.checkpoint ?: return
    val paper = view.paper
    if (paper == null) {
        var abandon by remember { mutableStateOf(false) }
        StudyCard(Modifier.padding(16.dp)) {
            Heading("中途续考", state.key)
            if (view.message.isBlank()) Text("正在读取本地试卷…") else {
                Text(view.message)
                Text("断点已保留，计时继续。下载所需材料后，请返回此页继续模考。")
                Button({ model.offline.value = true }) { Text("离线管理") }
                Button(controller::retryRestore) { Text("重新载入断点") }
                TextButton({ abandon = true }) { Text("放弃本次模考") }
            }
        }
        if (abandon) AlertDialog(onDismissRequest = { abandon = false },
            title = { Text("确认放弃本次模考？") }, text = { Text("将删除这次未交卷的作答和断点。") },
            confirmButton = { TextButton(controller::leave) { Text("确认放弃") } },
            dismissButton = { TextButton({ abandon = false }) { Text("保留断点") } })
        return
    }
    var confirm by remember(state.phase) { mutableStateOf("") }
    BackHandler { if (!state.done) confirm = "quit" }
    if (state.done) {
        StudyCard {
            if (view.message.isNotBlank()) {
                Text(view.message)
                Button({ controller.advance(retry = true) }) { Text("重试保存") }
            } else Text("正在生成成绩单…")
        }
        return
    }
    val plan = examStages(state.exam)
    val final = state.phase == plan.lastIndex
    if (confirm.isNotEmpty()) AlertDialog(
        onDismissRequest = { confirm = "" },
        title = { Text(if (confirm == "quit") "放弃本次模考？" else if (final) "确认交卷？" else "提前进入下一阶段？") },
        text = { Text(if (confirm == "quit") "放弃会删除本次断点。如需稍后继续，请切至后台，计时仍会继续。" else "本阶段将锁定，不可返回修改。") },
        confirmButton = { TextButton({
            if (confirm == "quit") controller.leave() else {
                if (final) pulse()
                controller.advance(state.phase)
            }
            confirm = ""
        }) { Text("确认") } }, dismissButton = { TextButton({ confirm = "" }) { Text("继续作答") } })
    val parts = remember(paper,state.phase) { paper.parts.filter { state.allows(it.type) } }
    var selected by rememberSaveable(state.phase) { mutableStateOf(parts.first().id) }
    val part = parts.firstOrNull { it.id == selected } ?: parts.first()
    Column(Modifier.fillMaxSize().padding(horizontal = 16.dp, vertical = 8.dp)) {
        Row(Modifier.fillMaxWidth()) {
            Column(Modifier.weight(1f)) {
                Text("全真模考 · " + plan[state.phase].first, style = MaterialTheme.typography.titleMedium)
                Countdown(state, final)
            }
            Button({ confirm = "next" }, Modifier.testTag("exam-next")) { Text(if (final) "交卷" else "提前进入下一阶段") }
        }
        if (part.type == "listening") {
            Button(controller::play, enabled = !state.played && view.track != null) {
                Text(if (state.played) "已使用播放机会" else if (view.track == null) "未找到缓存" else "播放听力 · 仅一次")
            }
        }
        if (parts.size > 1) LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            items(parts) { p -> FilterChip(part == p, { selected = p.id }, { Text(p.title) }) }
        }
        key(part.id) {
            LazyColumn(Modifier.fillMaxSize(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                if (part.type != "listening") items(part.passages) { passage ->
                    Text(passage.text)
                    passage.images.forEach { PaperImage(model,it,null) }
                }
                items(part.items,key = Question::uid) { q ->
                    StudyCard {
                        Text(q.number.toString() + ". " + q.stem)
                        q.images.forEach { PaperImage(model,it,null) }
                        if (q.options.isEmpty()) {
                            OutlinedTextField(state.drafts[q.uid].orEmpty(), { controller.answer(q,it) },
                                modifier = Modifier.fillMaxWidth().testTag("exam-draft"), minLines = 7, label = { Text("我的作答") })
                        } else for (option in q.options) {
                            val chosen = state.answers[q.uid] == option.key
                            OutlinedButton({ controller.answer(q, option.key) }, Modifier.fillMaxWidth()) {
                                Text((if (chosen) "● " else "") + option.key + ". " + option.label, Modifier.fillMaxWidth())
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun Countdown(state: ExamCheckpoint, final: Boolean) {
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) {
        while (true) { now = System.currentTimeMillis(); delay(500) }
    }
    val left = ((state.remaining(now)+999)/1000).toInt()
    Text(examTime(left))
    if (final && left <= 300) Text("距交卷不足 5 分钟", Modifier.semantics { liveRegion = LiveRegionMode.Polite })
}

@Composable
private fun Report(model: FolioModel, row: JsonObject, paper: Paper?) {
    val parts = paper?.parts.orEmpty()
    val key = row.str("paper_key")
    val exam = row.str("exam")
    var rating by remember(row) { mutableStateOf(false) }
    val plan = examStages(exam)
    val times = row.items("used").mapIndexedNotNull { i, value ->
        val (title, limit) = plan.getOrNull(i) ?: return@mapIndexedNotNull null
        title + " " + examTime((value as? JsonPrimitive)?.intOrNull ?: 0) + " / " + examTime(limit)
    }
    LazyColumn(Modifier.fillMaxSize().testTag("exam-report"), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        item {
            TextButton(model.hall::leave) { Text("返回研习") }
            Heading("全真模考成绩单", (paper?.header?.title ?: key) + if (row.str("resumed")=="true") " · 中途续考" else "")
            StudyCard {
                Text("客观题估算分 " + row.str("objective"))
                Text(if ("total" in row) "总分估算 " + row.str("total") + if (exam=="kaoyan") " / 100" else " / 710" else "写译待自评")
                val scores = remember(paper, row) { breakdown(paper, row) }
                Text(scores.joinToString("　") { it.name + " " + (it.points ?: "待自评") + " / " + it.maximum })
                Text("实际用时 / 参考用时　" + times.joinToString("　"))
                Text("按题型权重估算，非官方等值分。早年卷仅统计收录的题目。")
                Button({ rating = !rating }) { Text(if (rating) "收起自评" else "写译五维自评") }
            }
        }
        if (paper == null) {
            item { Text("本机尚未缓存原卷，可先核对已同步的草稿和自评，缓存后再查看逐题解析。") }
            items(row.obj("drafts").keys.toList()) { uid ->
                StudyCard {
                    Text(uid, style = MaterialTheme.typography.labelMedium)
                    Text(row.obj("drafts").str(uid).ifBlank { "未作答" })
                }
            }
        }
        if (rating) item { Assessment(model, row) }
        item { VideoGuide(model,VideoTarget(key,paper?.header?.title ?: key)) }
        for (part in parts) {
            items(part.items.filter { it.options.isEmpty() || it.answer != row.obj("answers").str(it.uid) }, key = Question::uid) { q ->
                StudyCard {
                    Text(part.title + " · " + q.number + " " + q.stem)
                    if (q.options.isEmpty()) Text(row.obj("drafts").str(q.uid).ifBlank { "未作答" })
                    else {
                        q.options.forEach { Text(it.key+". "+it.label) }
                        MistakePanel(model, q.uid)
                        Text("所选 " + row.obj("answers").str(q.uid).ifBlank { "未答" } + " · 答案 " + q.answer)
                    }
                    Text(q.explanation)
                    VideoGuide(model,VideoTarget(key,paper?.header?.title ?: key,part.id,part.title,q.uid,q.number.toString()))
                }
            }
        }
    }
}

@Composable
private fun Assessment(model: FolioModel, row: JsonObject) {
    val scores = remember(row) { listOf("writing","translation").map { field ->
        mutableStateListOf<Int>().apply {
            repeat(5) { add((row.items(field).getOrNull(it) as? JsonPrimitive)?.intOrNull ?: 0) }
        }
    } }
    StudyCard {
        scores.forEachIndexed { index, values ->
            Text((if (index==0) "写作" else "翻译")+" · "+values.sum()+" / 15")
            examDimensions.forEachIndexed { i, name ->
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                    Text(name,Modifier.padding(top=12.dp))
                    for (n in 0..3) FilterChip(values[i]==n,{ values[i]=n },{ Text(n.toString()) })
                }
            }
        }
        Button({ model.hall.assess(scores[0].toList(),scores[1].toList()) }) { Text("保存自评并估分") }
    }
}

@Composable
internal fun ScoreHistory(model: FolioModel, records: JsonObject) {
    var exam by rememberSaveable { mutableStateOf(model.exam.value) }
    val rows = remember(records,exam) { records.rows("examSims").filter { it.str("exam")==exam }.sortedBy { it.num("submitted_at") } }
    val primary = MaterialTheme.colorScheme.primary
    val secondary = MaterialTheme.colorScheme.tertiary
    StudyCard {
        ExamPicker(exam) { exam=it }
        if (rows.isEmpty()) Text("暂无模考成绩，请先在真题文库完成全真模考。") else {
            val cap = if (exam=="kaoyan") 100 else 710
            Row {
                Text("● 客观分　",color=primary)
                Text("● 总分　",color=secondary)
                Text("满分 $cap")
            }
            Canvas(Modifier.fillMaxWidth().height(155.dp).padding(8.dp)) {
                drawLine(primary.copy(alpha=.35f),Offset(0f, size.height),Offset(size.width,size.height),2f)
                for ((field,color) in listOf("objective" to primary, "total" to secondary)) {
                    var previous: Offset? = null
                    rows.forEachIndexed { i,r ->
                        val p = if (field in r) Offset(if (rows.size==1) size.width/2 else size.width*i/(rows.size-1),
                            size.height*(1-r.num(field).toFloat()/cap)) else null
                        if (p != null) {
                            previous?.let { drawLine(color,it,p,2.dp.toPx()) }
                            drawCircle(color,4.dp.toPx(),p)
                        }
                        previous = p
                    }
                }
            }
            LazyRow {
                items(rows.reversed()) { r ->
                    TextButton({model.hall.open(r.str("paper_key"),result=r)}) {
                        val day = Instant.ofEpochSecond(r.num("submitted_at").toLong()).atZone(ZoneId.systemDefault()).toLocalDate()
                        Text("$day · "+r.str("paper_key")+"\n客观 "+r.str("objective")+" · "+r.str("total").ifBlank { "补充自评" })
                    }
                }
            }
        }
    }
}
