package io.github.dkvkvk.verbafolio.ui

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.dkvkvk.verbafolio.domain.*
import kotlinx.coroutines.delay
import kotlinx.serialization.json.JsonObject
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter

private val reviewTabs = listOf("待复习", "收藏夹", "学情")

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ReviewPage(model: FolioModel) {
    val archive by model.archive.collectAsStateWithLifecycle()
    val drill by model.drill.collectAsStateWithLifecycle()
    if (drill != null) { DrillScreen(model, checkNotNull(drill)); return }

    var activeTab by rememberSaveable { mutableIntStateOf(0) }
    var showDrillSetup by rememberSaveable { mutableStateOf(false) }
    var showBookletSheet by rememberSaveable { mutableStateOf(false) }
    var collectionType by rememberSaveable { mutableStateOf("收藏题目") }
    var exam by rememberSaveable { mutableStateOf("") }
    var section by rememberSaveable(activeTab, collectionType, exam) { mutableStateOf("") }
    var showMastered by rememberSaveable { mutableStateOf(false) }
    var boundOnly by rememberSaveable { mutableStateOf(false) }

    val snapshot = archive.obj("snapshot")
    val now by produceState(System.currentTimeMillis() / 1000) {
        while (true) { delay(60000); value = System.currentTimeMillis() / 1000 }
    }
    val due = remember(snapshot, now) { Vocabulary.queue(snapshot, now).size }
    val wrongWords = remember(snapshot) { Vocabulary.mistakes(snapshot).size }
    val mistakes = remember(archive) { Review.mistakes(archive) }
    val pendingMistakes = remember(mistakes) { mistakes.count { !it.mastered } }
    val favorites = remember(archive) { Review.favorites(archive) }
    val highlights = remember(archive) { Review.highlights(archive) }
    val bindings = remember(archive) { VideoGuides.boundKeys(archive.obj("web_records")) }

    val filteredMistakes = remember(mistakes, showMastered, exam, bindings, boundOnly) {
        mistakes.filter { entry ->
            entry.mastered == showMastered &&
                (exam.isBlank() || model.repository.header(entry.key)?.exam == exam) &&
                (!boundOnly || VideoGuides.hasBinding(bindings, entry))
        }
    }
    val mistakeLabels = remember(filteredMistakes) { filteredMistakes.map { it.label }.distinct() }
    val visibleMistakes = remember(filteredMistakes, section) {
        filteredMistakes.filter { section !in mistakeLabels || it.label == section }
    }

    val collectionSource = if (collectionType == "高亮摘抄") highlights else favorites
    val visibleCollection = remember(collectionSource, exam) {
        collectionSource.filter { entry -> exam.isBlank() || model.repository.header(entry.key)?.exam == exam }
    }

    Column(Modifier.fillMaxSize()) {
        // Pinned clean header with explicit booklet export entry
        Row(
            Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp, top = 12.dp, bottom = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Column(Modifier.weight(1f)) {
                Text("温故复习", style = MaterialTheme.typography.headlineMedium)
                Text(
                    "待重做 $pendingMistakes 题 · 到期 $due 词 · 错词 $wrongWords",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            TextButton(
                onClick = { showBookletSheet = true },
                modifier = Modifier.testTag("review-export-btn"),
            ) { Text("考前速记册") }
        }

        // Clean 3-tab structure: 待复习 / 收藏夹 / 学情
        PrimaryTabRow(
            selectedTabIndex = activeTab,
            containerColor = MaterialTheme.colorScheme.surface,
            divider = { HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant) },
        ) {
            reviewTabs.forEachIndexed { idx, title ->
                Tab(
                    selected = activeTab == idx,
                    onClick = { activeTab = idx },
                    text = { Text(title) },
                    modifier = Modifier.testTag("review-tab-$idx"),
                )
            }
        }

        when (activeTab) {
            0 -> {
                // Tab 1: 待复习 — immediately actionable due words, wrong words, smart drill & mistakes
                LazyColumn(
                    Modifier.weight(1f).fillMaxWidth().testTag("review-pending-list"),
                    contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    item {
                        StudyCard {
                            if (due > 0 || wrongWords > 0) Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                if (due > 0) Button(
                                    onClick = { model.startWords(DUE) },
                                    modifier = Modifier.weight(1f),
                                    contentPadding = PaddingValues(horizontal = 6.dp),
                                ) { Text("到期复习 · $due") }
                                if (wrongWords > 0) OutlinedButton(
                                    onClick = { model.startWords(WRONG) },
                                    modifier = Modifier.weight(1f),
                                    contentPadding = PaddingValues(horizontal = 6.dp),
                                ) { Text("错词重练 · $wrongWords") }
                            }
                            Row(
                                Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text("按错因与题型重练", modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                FilterChip(
                                    selected = showDrillSetup,
                                    onClick = { showDrillSetup = !showDrillSetup },
                                    label = { Text("智能错题组卷") },
                                    modifier = Modifier.heightIn(min = 48.dp),
                                )
                            }
                        }
                    }
                    if (showDrillSetup) {
                        item(key = "drill-setup") {
                            Box(Modifier.animateItem()) { DrillSetup(model) }
                        }
                    }
                    item {
                        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                listOf("" to "全部", "cet4" to "四级", "cet6" to "六级", "kaoyan" to "考研").forEach { (key, name) ->
                                    FilterChip(key == exam, { exam = key }, { Text(name) }, modifier = Modifier.heightIn(min = 48.dp))
                                }
                                FilterChip(boundOnly, { boundOnly = !boundOnly; section = "" }, { Text("已绑定讲解") }, modifier = Modifier.heightIn(min = 48.dp))
                            }
                            if (mistakeLabels.size > 1) {
                                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                    (listOf("") + mistakeLabels).forEach { name ->
                                        FilterChip(
                                            selected = name == section || (name.isEmpty() && section !in mistakeLabels),
                                            onClick = { section = name },
                                            label = { Text(name.ifEmpty { "全部题型" }) },
                                            modifier = Modifier.heightIn(min = 48.dp),
                                        )
                                    }
                                }
                            }
                            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                                Text(
                                    (if (showMastered) "已掌握错题" else "待重做错题") + " · " + visibleMistakes.size,
                                    style = MaterialTheme.typography.titleMedium,
                                    modifier = Modifier.weight(1f),
                                )
                                TextButton({ showMastered = !showMastered; section = "" }) {
                                    Text(if (showMastered) "查看待重做" else "查看已掌握")
                                }
                            }
                        }
                    }
                    if (visibleMistakes.isEmpty()) {
                        item {
                            StudyCard {
                                Text(
                                    if (boundOnly) "这里还没有已绑定视频讲解的错题。判分后可在解析中为本题、大题或整卷绑定 B 站讲解。"
                                    else if (showMastered) "暂无已掌握的题目。"
                                    else "太棒了，当前范围没有待重做的错题。",
                                )
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    if (boundOnly || exam.isNotBlank()) {
                                        TextButton({ boundOnly = false; section = ""; exam = "" }) { Text("清除筛选") }
                                    }
                                    TextButton({ model.page.value = Destination.Workbench }) { Text("去练真题") }
                                }
                            }
                        }
                    } else {
                        items(visibleMistakes, key = { "m:" + it.key + it.uid + it.record.str("id") + it.number }) { item ->
                            val row = item.record
                            val paper = model.repository.header(item.key)
                            StudyCard {
                                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    Text(
                                        paper?.title ?: row.str("title").ifEmpty { "历史试卷" },
                                        Modifier.weight(1f),
                                        style = MaterialTheme.typography.labelMedium,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    if (item.errors > 0) {
                                        Surface(shape = RoundedCornerShape(8.dp), color = MaterialTheme.colorScheme.errorContainer) {
                                            Text(
                                                "错 ${item.errors} 次",
                                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
                                                style = MaterialTheme.typography.labelSmall,
                                                color = MaterialTheme.colorScheme.onErrorContainer,
                                            )
                                        }
                                    }
                                }
                                Text(
                                    item.label + (if (item.number.isEmpty()) "" else " · 第 ${item.number} 题"),
                                    style = MaterialTheme.typography.titleMedium,
                                )
                                if (row.str("stem").isNotBlank()) {
                                    Text(
                                        row.str("stem"),
                                        maxLines = 2,
                                        overflow = TextOverflow.Ellipsis,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    Button({ model.openWrong(row, redo = true) }) { Text("重做") }
                                    OutlinedButton({ model.resolveWrong(item.uid, !item.mastered) }) {
                                        Text(if (item.mastered) "移回错题" else "已掌握")
                                    }
                                    TextButton({ model.openWrong(row) }) { Text("打开原题") }
                                }
                                var expanded by rememberSaveable(item.uid, boundOnly) { mutableStateOf(boundOnly) }
                                TextButton({ expanded = !expanded }) { Text(if (expanded) "收起讲解与错因" else "讲解与错因") }
                                if (expanded) {
                                    VideoGuide(
                                        model,
                                        VideoTarget(
                                            item.key,
                                            paper?.title ?: item.key,
                                            row.str("section_id").ifBlank { item.section },
                                            item.label,
                                            item.uid,
                                            item.number,
                                        ),
                                    )
                                    MistakePanel(model, item.uid)
                                }
                            }
                        }
                    }
                }
            }

            1 -> {
                // Tab 2: 收藏夹 — bookmarked questions + text highlights + bound video links
                LazyColumn(
                    Modifier.weight(1f).fillMaxWidth(),
                    contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    item {
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                FilterChip(
                                    selected = collectionType == "收藏题目",
                                    onClick = { collectionType = "收藏题目" },
                                    label = { Text("收藏题目 (${favorites.size})") },
                                )
                                FilterChip(
                                    selected = collectionType == "高亮摘抄",
                                    onClick = { collectionType = "高亮摘抄" },
                                    label = { Text("高亮摘抄 (${highlights.size})") },
                                )
                            }
                            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                listOf("" to "全部", "cet4" to "四级", "cet6" to "六级", "kaoyan" to "考研").forEach { (key, name) ->
                                    FilterChip(key == exam, { exam = key }, { Text(name) }, modifier = Modifier.heightIn(min = 48.dp))
                                }
                            }
                        }
                    }
                    if (visibleCollection.isEmpty()) {
                        item {
                            StudyCard {
                                Text(
                                    if (collectionType == "高亮摘抄") "长按选取真题原文或听力原文，标注后会收纳在这里。"
                                    else "在题号旁点爱心收藏题目，稍后可从这里快速回到原题。",
                                )
                                TextButton({ model.page.value = Destination.Workbench }) { Text("去练真题") }
                            }
                        }
                    } else {
                        items(visibleCollection, key = { collectionType + it.key + it.uid + it.record.str("id") + it.number }) { item ->
                            val row = item.record
                            val paper = model.repository.header(item.key)
                            StudyCard {
                                Text(
                                    paper?.title ?: row.str("title").ifEmpty { "历史试卷" },
                                    style = MaterialTheme.typography.labelMedium,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                if (collectionType == "高亮摘抄") {
                                    Surface(
                                        shape = RoundedCornerShape(10.dp),
                                        color = MaterialTheme.colorScheme.surfaceVariant,
                                        modifier = Modifier.fillMaxWidth(),
                                    ) {
                                        Text(
                                            row.str("text"),
                                            modifier = Modifier.padding(10.dp),
                                            maxLines = 4,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                    if (row.str("note").isNotBlank()) {
                                        Text(row.str("note"), color = MaterialTheme.colorScheme.primary)
                                    }
                                    TextButton({ model.openWrong(row, highlight = true) }) { Text("回到原文") }
                                } else {
                                    Text(
                                        item.label + (if (item.number.isEmpty()) "" else " · 第 ${item.number} 题"),
                                        style = MaterialTheme.typography.titleMedium,
                                    )
                                    if (row.str("stem").isNotBlank()) {
                                        Text(
                                            row.str("stem"),
                                            maxLines = 2,
                                            overflow = TextOverflow.Ellipsis,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        )
                                    }
                                    TextButton({ model.openWrong(row) }) { Text("打开原题") }
                                }
                            }
                        }
                    }
                }
            }

            else -> {
                // Tab 3: 学情 — calm analytics dashboard (SRS 7-day forecast, causes, 90d heatmap, weekly report, mock curve)
                val causeCounts = remember(archive, mistakes) { MistakeTags.counts(archive, mistakes) }
                LazyColumn(
                    Modifier.weight(1f).fillMaxWidth().testTag("review-analytics-list"),
                    contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    item {
                        StudyCard {
                            Text("写译与复习概览", style = MaterialTheme.typography.titleMedium)
                            Text(
                                Writing.stats(archive.obj("web_records")),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                AnalyticsStat("待重做错题", "$pendingMistakes")
                                AnalyticsStat("已攻克错题", "${mistakes.size - pendingMistakes}")
                                AnalyticsStat("收藏与摘抄", "${favorites.size + highlights.size}")
                            }
                        }
                    }
                    item { SrsSevenDayForecastCard(snapshot) }
                    item { MistakeStats(causeCounts) }
                    item { ActivityCalendar(archive) }
                    item { ScoreHistory(model, archive.obj("web_records")) }
                }
            }
        }
    }

    if (showBookletSheet) {
        ModalBottomSheet(
            onDismissRequest = { showBookletSheet = false },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = MaterialTheme.colorScheme.surface,
        ) {
            Column(
                Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 18.dp).padding(bottom = 22.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                ExamExportPanel(model, archive)
            }
        }
    }
}

@Composable
private fun AnalyticsStat(label: String, value: String) {
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Text(value, style = MaterialTheme.typography.titleLarge, fontFamily = FontFamily.Monospace, color = MaterialTheme.colorScheme.primary)
        Text(label, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun SrsSevenDayForecastCard(snapshot: JsonObject) {
    val forecast = remember(snapshot) {
        val zone = ZoneId.systemDefault()
        val today = LocalDate.now(zone)
        val fmt = DateTimeFormatter.ofPattern("MM/dd")
        val counts = IntArray(7)
        for (row in snapshot.rows("vocabulary")) {
            val dueSec = row.num("due").toLong()
            if (dueSec <= 0L) continue
            val day = Instant.ofEpochSecond(dueSec).atZone(zone).toLocalDate()
            val offset = java.time.temporal.ChronoUnit.DAYS.between(today, day).toInt()
            if (offset <= 0) counts[0]++ else if (offset in 1..6) counts[offset]++
        }
        (0..6).map { i ->
            val lbl = if (i == 0) "今日" else today.plusDays(i.toLong()).format(fmt)
            lbl to counts[i]
        }
    }
    val maxCount = forecast.maxOfOrNull { it.second }?.coerceAtLeast(1) ?: 1
    StudyCard {
        Text("近 7 天待复习词卡预测", style = MaterialTheme.typography.titleMedium)
        Text(
            "按本机间隔复习计划统计每日到期词量，方便合理安排每日背词节奏。",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            forecast.forEach { (dayLabel, count) ->
                Row(
                    Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Text(dayLabel, style = MaterialTheme.typography.labelMedium, modifier = Modifier.width(44.dp))
                    LinearProgressIndicator(
                        progress = { (count.toFloat() / maxCount).coerceIn(0f, 1f) },
                        modifier = Modifier.weight(1f).height(7.dp).clip(RoundedCornerShape(4.dp)),
                        trackColor = MaterialTheme.colorScheme.surfaceVariant,
                    )
                    Text(
                        "$count",
                        style = MaterialTheme.typography.labelMedium,
                        fontFamily = FontFamily.Monospace,
                        color = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.width(34.dp),
                    )
                }
            }
        }
    }
}
