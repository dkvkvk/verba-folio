package io.github.dkvkvk.verbafolio.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import android.content.ClipData
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.dkvkvk.verbafolio.domain.*
import kotlinx.coroutines.*
import kotlinx.serialization.json.*

private val exams = mapOf("cet4" to "四级", "cet6" to "六级", "kaoyan" to "考研")
private val types = mapOf("writing" to "写作", "translation" to "翻译")
private fun JsonObject.id() = str("paper_key") to str("uid")
internal data class StudioCursor(val task: Pair<String, String>, val length: Int, val offset: Int)

private fun JsonObject.studioTitle(): String = str("title").ifBlank {
    val name = if (str("customPrompt").isNotBlank()) "自拟题目" else "写译草稿"
    exams[str("exam")]?.let { "$it · $name" } ?: name
}

@Composable
private fun Pick(label: String, values: List<String>, select: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        OutlinedButton({ open = true }) { Text("$label ▾") }
        DropdownMenu(open, { open = false }) {
            values.forEach { v -> DropdownMenuItem({ Text(v) }, { select(v); open = false }) }
        }
    }
}

@Composable
private fun Tools(content: @Composable RowScope.() -> Unit) {
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp), content = content)
}

@Composable
internal fun WritingStudio(model: FolioModel, initialTaskJson: String = "", exit: () -> Unit) {
    val state by model.archive.collectAsStateWithLifecycle()
    val records = state.obj("web_records")
    val rows = remember(records) { records.rows("compositions").associateBy { it.id() } }
    val guide = remember { Json.parseToJsonElement(model.assets.asset("writing-guide.json")).jsonObject }
    val catalogue by produceState<List<JsonObject>?>(null) {
        value = withContext(Dispatchers.Default) { Json.parseToJsonElement(model.assets.asset("writing-tasks.json")).jsonArray.map { it.jsonObject } }
    }
    val tasks = catalogue.orEmpty()
    var active by rememberSaveable(initialTaskJson) { mutableStateOf(initialTaskJson) }
    var custom by rememberSaveable { mutableStateOf("") }
    var creating by rememberSaveable { mutableStateOf(false) }
    val studyExam by model.exam.collectAsStateWithLifecycle()
    val chosenExam by model.studioExam.collectAsStateWithLifecycle()
    val exam = chosenExam ?: exams[studyExam] ?: "全部考试"
    val customExam = exams.entries.find { it.value == exam }?.key ?: studyExam.takeIf { it in exams } ?: "cet6"
    var type by rememberSaveable { mutableStateOf("全部题型") }
    var year by rememberSaveable { mutableStateOf("年份") }
    var status by rememberSaveable { mutableStateOf("状态") }
    val requested = remember(active) { active.takeIf { it.isNotEmpty() }?.let { Json.parseToJsonElement(it).jsonObject } }
    val resume = requested?.str("resume") == "true"
    fun back() { if (active.isEmpty() || resume) exit() else active = "" }
    BackHandler { back() }
    if (requested != null) {
        val previous = rows[requested.id()]
        if (resume && (previous == null || previous.str("deleted") == "true")) {
            TextButton(onClick = ::back) { Text("草稿已不存在，返回今日") }
            return
        }
        if (resume && catalogue == null) {
            LinearProgressIndicator(Modifier.fillMaxWidth())
            return
        }
        val task = remember(requested, catalogue) {
            if (!resume) requested else tasks.find { it.id() == requested.id() } ?: buildJsonObject {
                put("uid", requested.str("uid")); put("paper_key", requested.str("paper_key"))
                put("exam", requested.str("exam")); put("type", previous?.str("type").orEmpty().ifBlank { "writing" })
                put("prompt", previous?.str("customPrompt").orEmpty().ifBlank { "本机暂无原题，可继续编辑已保存的草稿。" })
            }
        }
        key(task.id()) { StudioEditor(task, previous, guide, model, resume, ::back) }
        return
    }
    fun stage(t: JsonObject): String {
        val row = rows[t.id()]
        return when {
            row?.containsKey("selfScore") == true -> "已自评"
            row?.str("draft").isNullOrEmpty() -> "未写"
            else -> "草稿"
        }
    }
    val all = remember(rows, tasks) {
        val byId = tasks.associateBy { it.id() }.toMutableMap()
        for ((id, row) in rows) {
            if (row.str("deleted") == "true") continue
            if (row.str("customPrompt").isNotBlank() || (row.unfinishedDraft() && id !in byId)) {
                // Imported drafts may not have an installed prompt. Never copy draft text
                // into the saved navigation arguments.
                byId[id] = buildJsonObject {
                    listOf("uid", "paper_key", "exam", "type", "taskType", "customPrompt").forEach { key ->
                        row[key]?.let { put(key, it) }
                    }
                    if (row.str("customPrompt").isBlank()) put("prompt", "本机暂无原题，可继续编辑已保存的草稿。")
                }
            }
        }
        byId.values.sortedByDescending { task ->
            rows[task.id()]?.takeIf { it.unfinishedDraft() }?.num("updated_at") ?: -1.0
        }
    }
    val otherDrafts = remember(all, rows, exam) {
        if (exam == "全部考试") 0 else all.count { exams[it.str("exam")] != exam && rows[it.id()]?.unfinishedDraft() == true }
    }
    val filtered = remember(all, rows, exam, type, year, status) {
        all.filter { t ->
            (exam == "全部考试" || exams[t.str("exam")] == exam) && (type == "全部题型" || types[t.str("type")] == type) &&
                (year == "年份" || t.str("year") == year) && (status == "状态" || stage(t) == status)
        }
    }
    Column(Modifier.fillMaxSize().imePadding().padding(horizontal = 14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Tools { TextButton(::back) { Text("← 真题") }; Text("写译工坊", style = MaterialTheme.typography.headlineMedium) }
        Surface(shape = RoundedCornerShape(12.dp), color = MaterialTheme.colorScheme.surfaceVariant, modifier = Modifier.fillMaxWidth()) {
            Text(Writing.stats(records), modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Tools {
            Pick(exam, listOf("全部考试") + exams.values) { model.studioExam.value = it }
            Pick(type, listOf("全部题型") + types.values) { type = it }
            Pick(year, listOf("年份") + tasks.map { it.str("year") }.distinct().sortedDescending()) { year = it }
            Pick(status, listOf("状态","未写","草稿","已自评")) { status = it }
        }
        Tools {
            Button({ active = filtered.random().toString() }, enabled = filtered.isNotEmpty()) { Text("随机抽一题") }
            TextButton({ creating = true }) { Text("自定义题目") }
            Text("共 " + filtered.size + " 题")
        }
        if (creating) AlertDialog(onDismissRequest = { creating = false }, title = { Text("自拟题目") }, text = {
            Column {
                Text(exams.getValue(customExam) + (types.values.find { it == type } ?: "写作") + " · 可在列表筛选中更改")
                OutlinedTextField(custom, { custom = it }, label = { Text("题目或原文") })
            }
        }, confirmButton = {
            TextButton({
                val kind = types.entries.find { it.value == type }?.key ?: "writing"
                active = buildJsonObject {
                    put("paper_key","custom"); put("uid","custom-" + java.util.UUID.randomUUID())
                    put("exam", customExam)
                    put("type",kind); put("taskType",kind); put("customPrompt",custom)
                }.toString()
                creating = false; custom = ""
            }, enabled = custom.isNotBlank()) { Text("开始练习") }
        })
        LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (otherDrafts > 0) item {
                Text("其他考试有 $otherDrafts 篇草稿，选「全部考试」可查看。",
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (filtered.isEmpty()) item {
                Text(if (status == "草稿") "还没有匹配的草稿。选一道题开始写，内容会自动保存。" else "没有匹配的题目，可自拟题目或重置筛选。")
                TextButton({ model.studioExam.value = "全部考试"; type = "全部题型"; year = "年份"; status = "状态" }) { Text("重置筛选") }
            }
            itemsIndexed(filtered, key = { _, task -> task.str("paper_key") + ":" + task.str("uid") }) { i, task ->
                val stateLabel = stage(task)
                val badgeBg = when (stateLabel) {
                    "已自评" -> MaterialTheme.colorScheme.secondaryContainer
                    "草稿" -> MaterialTheme.colorScheme.surfaceVariant
                    else -> MaterialTheme.colorScheme.background
                }
                val badgeFg = when (stateLabel) {
                    "已自评" -> MaterialTheme.colorScheme.onSecondaryContainer
                    else -> MaterialTheme.colorScheme.onSurfaceVariant
                }
                OutlinedCard({ active = task.toString() }, Modifier.fillMaxWidth().testTag("studio-task-$i"),
                    shape = RoundedCornerShape(16.dp),
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    colors = CardDefaults.outlinedCardColors(containerColor = MaterialTheme.colorScheme.surface)) {
                    Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(task.studioTitle() + " · " + types[task.str("type")].orEmpty(),
                                Modifier.weight(1f), style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary)
                            Surface(shape = RoundedCornerShape(8.dp), color = badgeBg,
                                border = if (stateLabel == "未写") BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant) else null) {
                                Text(stateLabel, modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
                                    style = MaterialTheme.typography.labelSmall, color = badgeFg)
                            }
                        }
                        val draft = rows[task.id()]?.takeIf { it.unfinishedDraft() }?.str("draft")?.takeLast(100)
                        Text(draft ?: task.str("prompt").ifBlank { task.str("customPrompt") }, maxLines = 2, overflow = TextOverflow.Ellipsis,
                            style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
        }
    }
}

@Composable
private fun StudioEditor(task: JsonObject, previous: JsonObject?, guide: JsonObject, model: FolioModel, fromToday: Boolean, back: () -> Unit) {
    val prompt = task.str("prompt").ifBlank { task.str("customPrompt") }
    val reference = task.str("reference")
    var record by remember { mutableStateOf(previous ?: buildJsonObject {
        listOf("uid","paper_key","exam","type","taskType","customPrompt").forEach { k -> task[k]?.let { put(k,it) } }
        put("draft", task.str("initialDraft")); put("ai_feedback",""); put("rubric_checks", JsonArray(emptyList()))
    }) }
    fun save(change: JsonObjectBuilder.() -> Unit) {
        record = buildJsonObject {
            record.forEach { (k,v) -> put(k,v) }
            change()
            put("updated_at", maxOf(record.num("updated_at") + .001, System.currentTimeMillis()/1000.0))
        }
        model.saveStudio(record)
    }
    LaunchedEffect(Unit) { if (previous == null && task.containsKey("customPrompt")) save {} }
    var draft by rememberSaveable(stateSaver = TextFieldValue.Saver) {
        val text = record.str("draft")
        val pos = model.studioCursor?.takeIf { it.task == task.id() && it.length == text.length }
        mutableStateOf(TextFieldValue(text, TextRange(pos?.offset ?: text.length)))
    }
    var running by remember { mutableStateOf(false) }
    var review by rememberSaveable { mutableStateOf(false) }
    var bank by rememberSaveable { mutableStateOf(false) }
    var message by remember { mutableStateOf("") }
    val clipboard = LocalClipboard.current
    val report = remember(draft.text) { Writing.check(draft.text, task, guide) }
    val duration = record.num("durationSec").toInt()
    val left = (1800-duration).coerceAtLeast(0)
    LaunchedEffect(running) {
        while (running) {
            delay(1000)
            val elapsed = record.num("durationSec").toInt()+1
            save { put("durationSec",elapsed) }
            if (elapsed>=1800) running = false
        }
    }
    fun update(v: TextFieldValue) {
        if (draft.text != v.text) save { put("draft",v.text); put("ai_feedback","") }
        model.studioCursor = StudioCursor(task.id(), v.text.length, v.selection.end)
        draft = v
    }
    val scroll = rememberScrollState()
    val scope = rememberCoroutineScope()
    BoxWithConstraints(Modifier.fillMaxSize().navigationBarsPadding().imePadding().padding(horizontal = 16.dp)) {
        val wide = maxWidth >= 800.dp
        val typing = keyboardVisible()
        val scale = LocalDensity.current.fontScale.coerceAtLeast(1f)
        val draftLines = when {
            wide -> ((maxHeight - 272.dp) / (24.dp * scale)).toInt().coerceIn(3, 20)
            typing || maxHeight < 450.dp -> 3
            else -> 7
        }
        var promptOpen by rememberSaveable(task.str("uid")) { mutableStateOf(draft.text.isBlank()) }
        LaunchedEffect(typing, wide) {
            if (typing && !wide) promptOpen = false
        }
        val source: @Composable () -> Unit = {
            StudyCard {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(task.studioTitle(), Modifier.weight(1f),
                        style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.primary)
                    Surface(shape = RoundedCornerShape(8.dp), color = MaterialTheme.colorScheme.secondaryContainer) {
                        Text(types[task.str("type")].orEmpty(), modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                            style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSecondaryContainer)
                    }
                }
                Text(prompt, style = MaterialTheme.typography.bodyMedium)
                val images = task.items("images")
                if (images.isNotEmpty()) {
                    LaunchedEffect(Unit) { model.loadStudioImages(task.str("paper_key")) }
                    images.forEach { image -> PaperImage(model,image.jsonPrimitive.content.substringAfterLast('/')) {
                        model.loadStudioImages(task.str("paper_key"))
                    } }
                }
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(18.dp)) {
            if (wide) Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(12.dp)) {
                if (review) Reference(reference, model) else source()
            }
            Column(Modifier.weight(1f).verticalScroll(scroll), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    TextButton(back) { Text(if (fromToday) "← 今日" else "← 写译专项") }
                    Spacer(Modifier.weight(1f))
                    FilledTonalButton({ running = !running }, enabled = left > 0,
                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp)) {
                        Text("%02d:%02d".format(left/60,left%60) + if(running)" 暂停" else " 开始")
                    }
                    TextButton({ running=false;save { put("durationSec",0) } }) { Text("重置") }
                }
                if (!wide && !review) {
                    TextButton({ promptOpen = !promptOpen }, Modifier.testTag("studio-prompt-toggle")) {
                        Text(if (promptOpen) "收起题目" else "查看题目")
                    }
                    if (promptOpen) source()
                }
                val target = report.target
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text("${report.count} 词", style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.primary)
                    Spacer(Modifier.weight(1f))
                    Text(if(target==null)"按原文完整表达" else "目标 ${target.first}–${target.last} 词",
                        style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                if(target!=null) LinearProgressIndicator(
                    progress = { (report.count.toFloat()/target.last).coerceAtMost(1f) },
                    modifier = Modifier.fillMaxWidth().height(6.dp).clip(RoundedCornerShape(3.dp)),
                    trackColor = MaterialTheme.colorScheme.surfaceVariant,
                )
                if (!review) {
                    OutlinedTextField(draft, ::update, Modifier.fillMaxWidth().testTag("studio-draft"),
                        minLines = draftLines, maxLines = if (wide) draftLines else if (typing) 6 else 14,
                        shape = RoundedCornerShape(14.dp),
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedContainerColor = MaterialTheme.colorScheme.surface,
                            unfocusedContainerColor = MaterialTheme.colorScheme.surface,
                        ),
                        label = { Text("我的习作") }, placeholder = { Text("从第一句开始…") })
                    Tools {
                        OutlinedButton({ bank = true }) { Text("高分表达") }
                        Button({
                            running=false;review=true;save { put("completed_at",System.currentTimeMillis()/1000.0) }
                            scope.launch { scroll.scrollTo(0) }
                        }, enabled=draft.text.isNotBlank()) { Text("完成与复盘") }
                    }
                } else {
                    TextButton({ review=false }) { Text("← 继续修订") }
                    StudyCard {
                        Text(report.summary, style = MaterialTheme.typography.titleSmall)
                        report.notes.forEach { Text("• $it", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.primary) }
                    }
                    StudyCard {
                        Text("我的习作", style = MaterialTheme.typography.titleLarge)
                        Text(draft.text, style = MaterialTheme.typography.bodyLarge)
                    }
                    if (!wide) StudyCard { Reference(reference, model) }
                    StudyCard { Evaluation(record, guide) { patch -> save { patch.forEach { (k,v)->put(k,v) } } } }
                }
                Tools {
                    TextButton({
                        val revision=buildJsonObject { put("text", draft.text); put("at",System.currentTimeMillis()/1000.0) }
                        save { put("revisions",JsonArray(record.items("revisions")+revision)) }
                        message="已保存 v"+record.items("revisions").size
                    },enabled=draft.text.isNotBlank()) { Text("保存稿件") }
                    TextButton({
                        val promptText = "请按审题、结构、词汇、句式、语法五维各 0–3 分批改，给出逐句纠错、理由和润色全文。\n题目\n$prompt\n习作\n"+draft.text
                        scope.launch {
                            clipboard.setClipEntry(ClipEntry(ClipData.newPlainText("写译批改", promptText)))
                            message = "已复制题目和习作"
                        }
                    }) { Text("复制 AI 批改提示词") }
                }
                if(message.isNotEmpty()) Text(message)
                Spacer(Modifier.height(28.dp))
            }
        }
    }
    if(bank) PhraseSheet(guide,task.str("exam"),{bank=false}) { phrase ->
        val pos = draft.selection.min
        update(TextFieldValue(draft.text.replaceRange(pos,draft.selection.max,phrase),TextRange(pos+phrase.length)))
        bank=false
    }
}

@Composable
private fun Reference(text: String, model: FolioModel) {
    Text("参考作答 · 选词查义",style=MaterialTheme.typography.titleLarge)
    if(text.isEmpty()){Text("暂无参考作答");return}
    var value by remember { mutableStateOf(TextFieldValue(text)) }
    OutlinedTextField(value,{value=it},Modifier.fillMaxWidth(),readOnly=true)
    if(!value.selection.collapsed) {
        val term=text.substring(value.selection.min,value.selection.max).trim().take(160)
        val meaning by produceState("",term){ this.value=model.lookup(term).meaning }
        Text(meaning.ifBlank { "暂无本地释义" })
        TextButton({model.collect(term,text)}) { Text("收入生词本") }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PhraseSheet(guide: JsonObject, exam: String, close: ()->Unit, insert: (String)->Unit) {
    var search by remember { mutableStateOf("") }
    var group by remember { mutableStateOf("全部分类") }
    val phrases=guide.rows("phrases")
    ModalBottomSheet(onDismissRequest=close) {
        LazyColumn(Modifier.fillMaxWidth().navigationBarsPadding().imePadding().padding(16.dp), contentPadding = PaddingValues(bottom = 12.dp)) {
            item {
                OutlinedTextField(search,{search=it},label={Text("搜索表达")})
                Pick(group,listOf("全部分类")+phrases.map{it.str("group")}.distinct()){group=it}
            }
            items(phrases.filter { JsonPrimitive(exam) in it.items("exams") && (group=="全部分类"||it.str("group")==group) &&
                (it.str("en")+it.str("zh")).contains(search,true) }) { p ->
                ListItem(headlineContent={Text(p.str("en")+" · "+p.str("zh"))},supportingContent={Text(p.str("example"))},
                    modifier=Modifier.clickable { insert(p.str("en")+" ") })
            }
        }
    }
}

@Composable
private fun Evaluation(record: JsonObject, guide: JsonObject, save: (JsonObject)->Unit) {
    var scores by remember { mutableStateOf(List(5) { (record.items("rubric").getOrNull(it) as? JsonPrimitive)?.intOrNull ?: 0 }) }
    Text("五维自评　"+scores.sum()+" / 15",style=MaterialTheme.typography.titleLarge)
    guide.items("dimensions").forEachIndexed { i, dim ->
        Tools {
            Text(dim.jsonPrimitive.content, Modifier.padding(top=12.dp))
            (0..3).forEach { n -> FilterChip(scores[i]==n,{scores=scores.toMutableList().apply { set(i,n) }},{Text("$n")}) }
        }
    }
    Button({save(buildJsonObject {
        put("selfScore",scores.sum()); put("rubric",JsonArray(scores.map(::JsonPrimitive)))
        put("scoreHistory",JsonArray(record.items("scoreHistory")+JsonPrimitive(scores.sum())))
    })}) { Text("记录自评") }
    Text("历史趋势　"+record.items("scoreHistory").joinToString(" ") { "▁▂▃▄▅▆▇█"[(it.jsonPrimitive.int/2).coerceIn(0,7)].toString()+it })
    OutlinedTextField(record.str("reflection"),{save(buildJsonObject{put("reflection",it)})},label={Text("复盘笔记")})
    val rev=record.rows("revisions")
    if (rev.size>=2) {
        var first by remember { mutableIntStateOf(0) }
        var last by remember(rev.size) { mutableIntStateOf(rev.lastIndex) }
        val names=rev.indices.map { if(it==0)"初稿 v1" else "润色稿 v"+(it+1) }
        Tools {
            Pick(names[first],names){first=names.indexOf(it)}
            Pick(names[last],names){last=names.indexOf(it)}
        }
        val changes by produceState("",first,last) {
            value=withContext(Dispatchers.Default){Writing.diff(rev[first].str("text"),rev[last].str("text"))}
        }
        Text(changes)
    }
}
