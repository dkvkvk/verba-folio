package io.github.dkvkvk.verbafolio.ui

import androidx.core.content.edit

import android.graphics.BitmapFactory
import android.text.SpannableString
import android.text.Spanned
import android.text.style.BackgroundColorSpan
import android.view.ActionMode
import android.view.Menu
import android.view.MenuItem
import android.widget.TextView
import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import android.view.MotionEvent
import android.text.style.ForegroundColorSpan
import android.text.style.UnderlineSpan
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.*
import androidx.compose.foundation.pager.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.*
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.outlined.FavoriteBorder
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.animation.core.snap
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.positionInParent
import androidx.core.view.doOnLayout
import kotlinx.coroutines.*
import androidx.compose.foundation.Image
import androidx.compose.foundation.BorderStroke
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.dkvkvk.verbafolio.data.*
import io.github.dkvkvk.verbafolio.domain.*
import kotlinx.serialization.json.*

@Composable
internal fun Workbench(model: FolioModel, expanded: Boolean) {
    val paper by model.paper.collectAsStateWithLifecycle()
    val current = paper
    if (current == null) Catalog(model) else key(current.header.key) {
        if (current.reading != null) ReadingDesk(model, current, current.reading)
        else PracticeDesk(model, current, expanded)
    }
}

@Composable
private fun PracticeDesk(model: FolioModel, paper: Paper, expanded: Boolean) {
    val pulse = touchPulse(model)
    val partId by model.part.collectAsStateWithLifecycle()
    val section = paper.parts.find { it.id == partId } ?: paper.parts.first()
    val archive by model.archive.collectAsStateWithLifecycle()
    val choices by model.draftChoices.collectAsStateWithLifecycle()
    val submitted by model.graded.collectAsStateWithLifecycle()
    val redoUid by model.redoUid.collectAsStateWithLifecycle()
    val target by model.targetQuestion.collectAsStateWithLifecycle()
    val records = archive.obj("web_records")
    val drafts = records.rows("compositions").filter { it.str("paper_key") == paper.header.key }.associateBy { it.str("uid") }
    val highlights = records.rows("highlights").filter { it.str("paper_key") == paper.header.key &&
        it.str("deleted") != "true" && it.str("target") != "transcript" }
    val bookmarks = records.rows("bookmarks").mapTo(mutableSetOf()) { it.str("uid") }
    var directory by rememberSaveable { mutableStateOf(false) }
    var submit by rememberSaveable { mutableStateOf("") }
    var report by rememberSaveable { mutableStateOf(false) }
    var restart by rememberSaveable { mutableStateOf(false) }
    val grade = section.id in submitted && redoUid.isEmpty()
    val subjective = section.type == "writing" || section.type == "translation"
    val objective = paper.parts.filter { part -> part.items.any { it.options.isNotEmpty() } }
    fun done(q: Question) = !choices[q.uid].isNullOrEmpty() || (drafts[q.uid]?.num("completed_at") ?: 0.0) > 0
    fun go(part: Part, uid: String = "") {
        model.redoUid.value = ""
        model.markTarget.value = null
        model.targetQuestion.value = uid
        model.choosePart(part.id)
        directory = false
        report = false
    }
    BackHandler { model.closePaper() }
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(model::closePaper) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "返回") }
            Column(Modifier.weight(1f)) {
                Text(paper.header.title, style = MaterialTheme.typography.labelMedium, maxLines = 1)
                Text(if (redoUid.isEmpty()) section.title else "错题重做", style = MaterialTheme.typography.titleMedium)
            }
            if (redoUid.isEmpty()) {
                TextButton({ directory = true }) { Text("答题卡") }
                TextButton({ if (objective.all { it.id in submitted }) report = true else submit = "all" }) {
                    Text(if (objective.all { it.id in submitted }) "报告" else "交卷")
                }
            }
        }
        if (redoUid.isEmpty()) {
            val tabs = rememberLazyListState()
            LaunchedEffect(section.id) { tabs.scrollToItem(paper.parts.indexOf(section)) }
            Row(Modifier.fillMaxWidth().padding(horizontal = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                if (tabs.canScrollBackward) Text("‹", color = MaterialTheme.colorScheme.primary)
                LazyRow(Modifier.weight(1f), state = tabs,
                    horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    items(paper.parts, key = Part::id) { part ->
                        val n = part.items.count(::done)
                        FilterChip(part.id == section.id, { go(part) }, {
                            Text(part.title + if (n == part.items.size) " ✓" else "  $n/${part.items.size}")
                        })
                    }
                }
                if (tabs.canScrollForward) Text("›", color = MaterialTheme.colorScheme.primary)
            }
        }
        if (section.type == "listening") ListeningPanel(model, paper)
        key(section.id) {
            if (subjective) {
                Box(Modifier.weight(1f).fillMaxWidth().padding(horizontal = 14.dp), contentAlignment = Alignment.TopCenter) {
                    Subjective(paper.header.key, section, drafts, model)
                }
            } else {
                val prefKey = "question-${paper.header.key}-${section.id}"
                val start = section.items.indexOfFirst { it.uid == target }.takeIf { it >= 0 }
                    ?: model.prefs.getInt(prefKey, 0).coerceIn(section.items.indices)
                val pager = rememberPagerState(initialPage = start) { section.items.size }
                val scope = rememberCoroutineScope()
                fun focus(index: Int) {
                    if (index in section.items.indices && redoUid.isEmpty()) scope.launch { pager.scrollToPage(index) }
                }
                LaunchedEffect(target) {
                    val index = section.items.indexOfFirst { it.uid == target }
                    if (index >= 0) pager.scrollToPage(index)
                    model.targetQuestion.value = ""
                }
                LaunchedEffect(pager.settledPage) {
                    if (redoUid.isEmpty() && model.paper.value === paper && model.part.value == section.id) {
                        model.prefs.edit { putInt(prefKey, pager.settledPage) }
                        model.rememberStudy(paper.header, section, section.items[pager.settledPage])
                    }
                }
                val active = section.items[pager.currentPage]
                SideEffect { model.focusedUid = active.uid }
                val passage: @Composable () -> Unit = {
                    PassagePane(section, highlights, model, active.number, grade) { number ->
                        focus(section.items.indexOfFirst { it.number == number })
                    }
                }
                val card: @Composable (Boolean) -> Unit = { canExpand ->
                    Column(Modifier.fillMaxSize()) {
                        Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                            if (redoUid.isEmpty()) IconButton({ focus(pager.currentPage - 1) }, enabled = pager.currentPage > 0) {
                                Icon(Icons.AutoMirrored.Filled.KeyboardArrowLeft, "上一题")
                            }
                            Text("第 ${active.number} 题", style = MaterialTheme.typography.titleMedium)
                            if (redoUid.isEmpty()) IconButton({ focus(pager.currentPage + 1) }, enabled = pager.currentPage < section.items.lastIndex) {
                                Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, "下一题")
                            }
                            Spacer(Modifier.weight(1f))
                            val saved = active.uid in bookmarks
                            IconButton({ model.bookmark(active, !saved) }) {
                                Icon(if (saved) Icons.Filled.Favorite else Icons.Outlined.FavoriteBorder, if (saved) "取消收藏" else "收藏本题",
                                    tint = if (saved) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outline)
                            }
                            if (redoUid.isEmpty()) TextButton({ if (grade) restart = true else submit = "part" }) {
                                Text(if (grade) "重练" else "判分")
                            }
                        }
                        if (grade) {
                            val score = Practice.grade(section.items, choices)
                            Text("本大题答对 ${score.correct} / ${score.total}", Modifier.padding(horizontal = 18.dp),
                                color = MaterialTheme.colorScheme.primary)
                        }
                        HorizontalPager(pager, Modifier.weight(1f).testTag("questions"), userScrollEnabled = redoUid.isEmpty(),
                            verticalAlignment = Alignment.Top, key = { section.items[it].uid }) { page ->
                            QuestionCard(paper.header, section, section.items[page], choices, grade, redoUid.isNotEmpty(), model, canExpand)
                        }
                        if (redoUid.isEmpty() && pager.currentPage == section.items.lastIndex) {
                            val next = paper.parts.getOrNull(paper.parts.indexOf(section) + 1)
                            if (next != null) TextButton({ go(next) }, modifier = Modifier.align(Alignment.CenterHorizontally).padding(vertical = 4.dp)) {
                                Text("下一大题 · " + next.title)
                            }
                        }
                    }
                }
                Box(Modifier.weight(1f).fillMaxWidth()) {
                    when {
                        section.passages.isEmpty() -> card(false)
                        expanded -> Row(Modifier.fillMaxSize().padding(12.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            Surface(Modifier.weight(1.15f).fillMaxHeight(), shape = MaterialTheme.shapes.large) { passage() }
                            Surface(Modifier.weight(1f).fillMaxHeight(), shape = MaterialTheme.shapes.large) { card(false) }
                        }
                        else -> ReadingSplit(section.id, active.number, section.items.size, pager.currentPage + 1, passage, card)
                    }
                }
            }
        }
    }
    if (directory || report) {
        AnswerSheet(model, paper, choices, submitted, bookmarks, report, ::done, ::go) { directory = false; report = false }
    }
    if (submit.isNotEmpty()) {
        val all = submit == "all"
        val parts = if (all) objective else listOf(section)
        val missing = parts.sumOf { it.items.count { q -> !done(q) } }
        AlertDialog(onDismissRequest = { submit = "" }, title = { Text(if (all) "提交整卷？" else "提交本大题？") },
            text = { Text((if (missing > 0) "还有 $missing 道客观题未答。" else "") + "提交后显示答案与解析，写作和翻译单独自评。") },
            confirmButton = { TextButton({
                pulse()
                model.submit(parts.mapTo(mutableSetOf(), Part::id))
                submit = ""
                report = all
            }) { Text("确认提交") } },
            dismissButton = { TextButton({ submit = "" }) { Text("继续作答") } })
    }
    if (restart) AlertDialog(onDismissRequest = { restart = false }, title = { Text("重新练习本大题？") },
        text = { Text("本轮选项将清空，已提交的记录会保留。") },
        confirmButton = { TextButton({ model.restart(section); go(section, section.items.first().uid); restart = false }) { Text("重新练习") } },
        dismissButton = { TextButton({ restart = false }) { Text("取消") } })
}

@Composable
private fun ReadingSplit(
    id: String,
    activeNumber: Int,
    totalCount: Int,
    currentPos: Int,
    passage: @Composable () -> Unit,
    card: @Composable (Boolean) -> Unit,
) {
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val height = maxHeight
        val pixels = constraints.maxHeight.coerceAtLeast(1).toFloat()
        val collapsed = (78.dp / height).coerceIn(.12f, .24f)
        val half = .48f
        val expandedFrac = .85f
        var targetFraction by rememberSaveable(id) { mutableFloatStateOf(half) }
        var dragging by remember { mutableStateOf(false) }
        var dragFraction by remember { mutableFloatStateOf(half) }

        val animatedFraction by animateFloatAsState(
            targetValue = if (dragging) dragFraction else targetFraction.coerceIn(collapsed, expandedFrac),
            animationSpec = if (dragging) snap() else spring(dampingRatio = 1f, stiffness = Spring.StiffnessMediumLow),
            label = "reading-sheet-fraction",
        )
        val currentFraction = if (dragging) dragFraction else animatedFraction
        val sheetState = when {
            targetFraction <= (collapsed + half) / 2f -> 0
            targetFraction >= (half + expandedFrac) / 2f -> 2
            else -> 1
        }

        Column(Modifier.fillMaxSize()) {
            Box(Modifier.weight(1f)) { passage() }
            Surface(
                Modifier.fillMaxWidth().height(height * currentFraction.coerceIn(collapsed, expandedFrac)),
                shape = RoundedCornerShape(topStart = 22.dp, topEnd = 22.dp),
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                shadowElevation = 8.dp,
            ) {
                Column(Modifier.fillMaxSize()) {
                    Column(
                        Modifier
                            .fillMaxWidth()
                            .testTag("handle")
                            .draggable(
                                state = rememberDraggableState { delta ->
                                    dragFraction = (dragFraction - delta / pixels).coerceIn(collapsed, expandedFrac)
                                },
                                orientation = Orientation.Vertical,
                                onDragStarted = {
                                    dragging = true
                                    dragFraction = currentFraction
                                },
                                onDragStopped = { velocity ->
                                    dragging = false
                                    targetFraction = when {
                                        velocity < -300f -> if (dragFraction > half - 0.05f) expandedFrac else half
                                        velocity > 300f -> if (dragFraction < half + 0.05f) collapsed else half
                                        dragFraction >= half + 0.10f -> expandedFrac
                                        dragFraction <= half - 0.10f -> collapsed
                                        else -> half
                                    }
                                },
                            )
                            .clickable(onClickLabel = "切换答题面板高度") {
                                targetFraction = when (sheetState) {
                                    0 -> half
                                    1 -> expandedFrac
                                    else -> collapsed
                                }
                            }
                            .padding(top = 8.dp, bottom = 4.dp, start = 14.dp, end = 10.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Surface(
                            Modifier.size(44.dp, 4.dp),
                            color = MaterialTheme.colorScheme.outline.copy(alpha = 0.7f),
                            shape = RoundedCornerShape(4.dp),
                        ) {}
                        Row(
                            Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Text(
                                if (sheetState == 0) "第 $activeNumber 题" else "答题 · $currentPos / $totalCount",
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.weight(1f),
                                maxLines = 1,
                            )
                            SheetStatePill("原文", sheetState == 0, "sheet-collapsed") { targetFraction = collapsed }
                            SheetStatePill("分栏", sheetState == 1, "sheet-half") { targetFraction = half }
                            SheetStatePill("展开答题", sheetState == 2, "sheet-expanded") { targetFraction = expandedFrac }
                        }
                    }
                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                    Box(Modifier.weight(1f).fillMaxWidth()) {
                        card(sheetState != 2)
                        if (dragging || kotlin.math.abs(currentFraction - targetFraction.coerceIn(collapsed, expandedFrac)) > .005f) {
                            // Keep taps from reaching an option while the sheet is sliding under the finger.
                            Box(Modifier.matchParentSize().pointerInput(Unit) {
                                awaitPointerEventScope {
                                    while (true) awaitPointerEvent().changes.forEach { it.consume() }
                                }
                            })
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun SheetStatePill(label: String, selected: Boolean, tag: String, onClick: () -> Unit) {
    Surface(
        onClick = onClick,
        shape = RoundedCornerShape(8.dp),
        color = if (selected) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceVariant,
        modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 44.dp).testTag(tag),
    ) {
        Box(contentAlignment = Alignment.Center) {
            Text(
                label,
                modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                style = MaterialTheme.typography.labelSmall,
                fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                color = if (selected) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
private fun AnswerSheet(model: FolioModel, paper: Paper, choices: Map<String, String>, graded: Set<String>, bookmarks: Set<String>,
                        report: Boolean, done: (Question) -> Boolean, go: (Part, String) -> Unit, close: () -> Unit) {
    ModalBottomSheet(onDismissRequest = close, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        LazyColumn(Modifier.fillMaxWidth().padding(horizontal = 20.dp), contentPadding = PaddingValues(bottom = 22.dp)) {
            item {
                val score = Practice.grade(paper.parts.flatMap(Part::items), choices)
                Heading(if (report) "整卷报告" else "答题卡", if (report) "客观题答对 ${score.correct} / ${score.total} · ${score.percentage}%"
                    else "已答 ${paper.parts.sumOf { it.items.count(done) }} 题 · 点题号跳转")
                Text(
                    "图例：· 已答　✓ 答对　× 答错　★ 已收藏",
                    modifier = Modifier.padding(top = 6.dp),
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            val objective = paper.parts.filter { part -> part.items.any { it.options.isNotEmpty() } }
            if (report && objective.isNotEmpty() && objective.all { it.id in graded }) {
                item { VideoGuide(model, VideoTarget(paper.header.key, paper.header.title)) }
            }
            items(paper.parts, key = Part::id) { part ->
                Text(part.title, Modifier.padding(top = 12.dp), style = MaterialTheme.typography.titleMedium)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    part.items.forEach { q ->
                        val isGraded = part.id in graded && q.options.isNotEmpty()
                        val isCorrect = isGraded && done(q) && choices[q.uid] == q.answer
                        val isWrong = isGraded && done(q) && choices[q.uid] != q.answer
                        val result = when {
                            !done(q) -> ""
                            !isGraded -> " ·"
                            isCorrect -> " ✓"
                            else -> " ×"
                        }
                        val chipColors = if (isWrong) FilterChipDefaults.filterChipColors(
                            selectedContainerColor = MaterialTheme.colorScheme.errorContainer,
                            selectedLabelColor = MaterialTheme.colorScheme.onErrorContainer,
                        ) else FilterChipDefaults.filterChipColors()
                        FilterChip(done(q), { go(part, q.uid) },
                            { Text((if (q.uid in bookmarks) "★ " else "") + q.number + result) },
                            colors = chipColors)
                    }
                }
            }
        }
    }
}

@Composable
private fun QuestionCard(
    header: PaperHeader, part: Part, question: Question, choices: Map<String, String>, grade: Boolean,
    redo: Boolean, model: FolioModel, canExpand: Boolean,
) {
    val pulse = touchPulse(model)
    var retried by rememberSaveable(question.uid, redo) { mutableStateOf("") }
    val reveal = grade || retried.isNotEmpty()
    val scroll = rememberScrollState()
    LaunchedEffect(reveal) { if (reveal) scroll.scrollTo(0) }
    Column(Modifier.fillMaxSize().verticalScroll(scroll).padding(horizontal = 16.dp).padding(bottom = 16.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp)) {
        if (question.stem.isNotBlank()) Text(question.stem, style = MaterialTheme.typography.bodyLarge)
        if (reveal && !question.answer.isNullOrBlank()) {
            val chosen = if (redo) retried else choices[question.uid]
            val isRight = chosen == question.answer
            val isWrong = !chosen.isNullOrBlank() && !isRight
            val bannerBg = when {
                isRight -> MaterialTheme.colorScheme.secondaryContainer
                isWrong -> MaterialTheme.colorScheme.errorContainer
                else -> MaterialTheme.colorScheme.surfaceVariant
            }
            val bannerFg = when {
                isRight -> MaterialTheme.colorScheme.onSecondaryContainer
                isWrong -> MaterialTheme.colorScheme.onErrorContainer
                else -> MaterialTheme.colorScheme.onSurfaceVariant
            }
            Surface(
                shape = RoundedCornerShape(14.dp),
                color = bannerBg,
                modifier = Modifier.fillMaxWidth().padding(vertical = 2.dp),
            ) {
                Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(
                        (if (isRight) "✓ 答对 · " else if (isWrong) "✗ 答错 · " else "") +
                            "你的答案 ${chosen.orEmpty().ifBlank { "未答" }}  ·  正确答案 ${question.answer}",
                        style = MaterialTheme.typography.titleSmall,
                        color = bannerFg,
                    )
                    if (question.explanation.isNotBlank()) {
                        HorizontalDivider(color = bannerFg.copy(alpha = 0.18f))
                        Text(question.explanation, style = MaterialTheme.typography.bodyMedium, color = bannerFg)
                    }
                }
            }
            if (isWrong) MistakePanel(model, question.uid)
            VideoGuide(model, VideoTarget(header.key, header.title, part.id, part.title, question.uid, question.number.toString()))
            if (redo) Button(model::closePaper) { Text("返回复习") }
        } else if (question.type == "blank") {
            val hint = if (canExpand) "上拉横条展开答题" else "再点已选词可取消"
            Text("共 ${question.options.size} 项 · $hint", style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        ChoiceGrid(question.options, question.type) { option ->
            val assigned = if (!redo && question.type == "blank") part.items.firstOrNull {
                it.uid != question.uid && choices[it.uid] == option.key
            } else null
            val selected = (if (redo) retried else choices[question.uid]) == option.key
            val suffix = when {
                reveal && question.answer == option.key -> " ✓"
                reveal && selected -> " ✗"
                assigned != null -> " · " + assigned.number
                else -> ""
            }
            val correct = reveal && question.answer == option.key
            val missed = reveal && selected && !correct
            val colors = MaterialTheme.colorScheme
            val background = when {
                correct -> colors.secondaryContainer
                missed -> colors.errorContainer
                selected -> colors.primary
                assigned != null -> colors.surfaceVariant
                else -> colors.surface
            }
            val foreground = when {
                correct -> colors.onSecondaryContainer
                missed -> colors.onErrorContainer
                selected -> colors.onPrimary
                assigned != null -> colors.onSurfaceVariant
                else -> colors.onSurface
            }
            Surface(selected = selected, onClick = {
                if (redo) {
                    retried = option.key
                    pulse()
                    model.redo(question, option.key)
                } else model.answer(question, option.key)
            }, enabled = !reveal && assigned == null,
                modifier = Modifier.fillMaxWidth().fillMaxHeight().testTag("option-${question.number}-${option.key}"),
                shape = RoundedCornerShape(14.dp), color = background, contentColor = foreground,
                border = BorderStroke(if (selected || correct || missed) 1.5.dp else 1.dp,
                    when {
                        missed -> colors.error
                        selected || correct -> colors.primary
                        else -> colors.outlineVariant
                    })) {
                if (question.type == "blank") {
                    // Reserve the first line for the letter and its assignment. Long words
                    // keep the entire width, even when a different question uses the word.
                    Column(Modifier.defaultMinSize(minHeight = 48.dp).padding(horizontal = 5.dp, vertical = 4.dp),
                        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            Text(option.key, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold)
                            if (suffix.isNotEmpty() || selected) {
                                Text(suffix.trim().ifEmpty { "已选" }, style = MaterialTheme.typography.labelMedium)
                            }
                        }
                        Text(option.label, style = MaterialTheme.typography.bodyMedium, textAlign = TextAlign.Center,
                            fontWeight = if (selected || correct) FontWeight.SemiBold else FontWeight.Normal)
                    }
                } else if (question.type == "match") {
                    Box(Modifier.defaultMinSize(minHeight = 44.dp).padding(horizontal = 6.dp, vertical = 6.dp),
                        contentAlignment = Alignment.Center) {
                        Text(option.key + suffix,
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = if (selected || correct || assigned != null) FontWeight.SemiBold else FontWeight.Normal,
                            textAlign = TextAlign.Center)
                    }
                } else {
                    Row(Modifier.defaultMinSize(minHeight = 48.dp).padding(horizontal = 12.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        val badgeBg = when {
                            selected -> colors.onPrimary.copy(alpha = 0.2f)
                            correct -> colors.primary
                            missed -> colors.error
                            else -> colors.surfaceVariant
                        }
                        val badgeFg = when {
                            selected -> colors.onPrimary
                            correct -> colors.onPrimary
                            missed -> colors.onError
                            else -> colors.primary
                        }
                        Surface(shape = RoundedCornerShape(8.dp), color = badgeBg) {
                            Text(option.key, modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                                style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold, color = badgeFg)
                        }
                        Text("${option.label}$suffix", Modifier.weight(1f),
                            style = MaterialTheme.typography.bodyLarge,
                            fontWeight = if (selected || correct) FontWeight.SemiBold else FontWeight.Normal)
                    }
                }
            }
        }
    }
}

@Composable
private fun ChoiceGrid(options: List<Option>, type: String, content: @Composable (Option) -> Unit) {
    BoxWithConstraints {
        val scale = LocalDensity.current.fontScale.coerceAtLeast(1f)
        val wordWidth = when {
            options.any { it.label.length > 15 } -> 148.dp
            type == "blank" -> 108.dp
            else -> 114.dp
        }
        val columns = when {
            type == "match" -> (maxWidth / (53.dp * scale)).toInt().coerceIn(2, 16)
            type == "blank" || options.size >= 6 && options.all { it.label.length <= 22 } ->
                (maxWidth / (wordWidth * scale)).toInt().coerceIn(1, 5)
            else -> 1
        }
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            options.chunked(columns).forEach { row ->
                Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                    row.forEach { item -> Box(Modifier.weight(1f)) { content(item) } }
                    repeat(columns - row.size) { Spacer(Modifier.weight(1f)) }
                }
            }
        }
    }
}

@Composable
internal fun PassagePane(part: Part, marks: List<JsonObject>, model: FolioModel, number: Int, graded: Boolean,
                         translation: String = "", pick: (Int) -> Unit) {
    val paper by model.paper.collectAsStateWithLifecycle()
    val key = "scroll-" + paper?.header?.key + "-" + part.id
    val scroll = rememberScrollState(model.prefs.getInt(key, 0))
    val target by model.markTarget.collectAsStateWithLifecycle()
    LaunchedEffect(scroll, key) {
        snapshotFlow { scroll.value }.collect { model.prefs.edit { putInt(key, it) } }
    }
    Column(Modifier.fillMaxSize().verticalScroll(scroll).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        val drill by model.drill.collectAsStateWithLifecycle()
        val exam by model.hall.view.collectAsStateWithLifecycle()
        val eligible = graded && drill?.submitted != false && exam == null && part.type != "listening"
        var structure by remember(key, eligible) { mutableStateOf(false) }
        var chunks by remember(key, eligible) { mutableStateOf(false) }
        if (eligible) {
            LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                item {
                    FilterChip(structure, { structure = !structure }, { Text("精读 · 句子结构") },
                        modifier = Modifier.testTag("reading-structure"))
                }
                item {
                    FilterChip(chunks, { chunks = !chunks }, { Text("熟词僻义 / 搭配") },
                        modifier = Modifier.testTag("reading-chunks"))
                }
            }
            if (structure) Text("下划线：从句词　加粗：逻辑词　斜体：插入语或分号", style = MaterialTheme.typography.bodySmall)
        }
        part.passages.forEach { passage ->
            val explicit = target != null
            val blank = remember(passage, part.type, number) {
                if (part.type != "cloze") null else numberedBlank.findAll(passage.text)
                    .firstOrNull { it.groupValues[1].toInt() == number }?.range?.first
            }
            val destination = target?.minus(passage.offset) ?: blank
            val scope = rememberCoroutineScope()
            PassageText(passage, marks, model, if (part.type == "cloze") number else null, pick, destination,
                structure = structure && eligible, showChunks = chunks && eligible, exam = paper?.header?.exam.orEmpty()) { top ->
                if (explicit) model.markTarget.value = null
                scope.launch {
                    val height = scroll.viewportSize
                    if (explicit || top !in scroll.value..(scroll.value + height * 4 / 5)) {
                        scroll.scrollTo((top - height / 3).coerceAtLeast(0))
                    }
                }
            }
            passage.images.forEach { PaperImage(model, it) }
        }
        if (translation.isNotBlank()) {
            var visible by rememberSaveable(key) { mutableStateOf(false) }
            TextButton({ visible = !visible }) { Text(if (visible) "收起译文" else "查看参考译文") }
            if (visible) Text(translation)
        }
    }
}

private val numberedBlank = Regex("""_+\s*\((\d{1,3})\)\s*_+""")

@Composable
internal fun PassageText(passage: Passage, marks: List<JsonObject>, model: FolioModel,
                         number: Int?, pick: (Int) -> Unit, destination: Int?, target: String = "passage",
                         structure: Boolean = false, showChunks: Boolean = false, exam: String = "", locate: (Int) -> Unit) {
    val currentPick = rememberUpdatedState(pick)
    val currentLocate = rememberUpdatedState(locate)
    val accent = MaterialTheme.colorScheme.primary.toArgb()
    val blanks = remember(passage, number != null) {
        if (number == null) emptyList() else numberedBlank.findAll(passage.text).map { it.range to it.groupValues[1].toInt() }.toList()
    }
    var edited by remember(passage) { mutableStateOf<JsonObject?>(null) }
    val currentMarks = rememberUpdatedState(marks)
    val scale by model.scale.collectAsStateWithLifecycle()
    val color = MaterialTheme.colorScheme.onSurface.toArgb()
    var selection by remember(passage) { mutableStateOf<IntRange?>(null) }
    val handleSelection = rememberUpdatedState<(IntRange) -> Unit>({ selection = it })
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant.toArgb()
    val hints = remember(passage, structure) { if (structure) SentenceStructure.ranges(passage.text).toList() else emptyList() }
    val hits by produceState(emptyList<ChunkHit>(), passage, showChunks, exam) {
        value = if (!showChunks) emptyList() else withContext(Dispatchers.Default) { model.chunks.matches(passage.text, exam) }
    }
    val activeHits = if (showChunks) hits else emptyList()
    val currentHits = rememberUpdatedState(activeHits)
    var selectedHit by remember(passage, showChunks) { mutableStateOf<ChunkHit?>(null) }
    val selectHit = rememberUpdatedState<(ChunkHit) -> Unit>({ selectedHit = it })
    val formatted = remember(passage, marks, target, number, accent, secondary, hints, activeHits) {
        SpannableString(passage.text).apply {
            blanks.forEach { (range, n) ->
                setSpan(UnderlineSpan(), range.first, range.last + 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                setSpan(ForegroundColorSpan(accent), range.first, range.last + 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                if (n == number) setSpan(BackgroundColorSpan(0x66EABE59), range.first, range.last + 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            }
            marks.filter { it.str("target") == target }.sortedBy { it.num("updated_at") }.forEach { row ->
                val start = row.num("start").toInt() - passage.offset
                val end = row.num("end").toInt() - passage.offset
                if (start >= 0 && end <= length && start < end && passage.text.substring(start, end) == row.str("text")) {
                    val shade = when (row.str("color")) { "blue" -> 0x557EA9EA; "green" -> 0x5586BE8B; else -> 0x66EABE59 }
                    setSpan(BackgroundColorSpan(shade), start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                }
            }
            activeHits.forEach { hit ->
                setSpan(UnderlineSpan(), hit.range.first, hit.range.last + 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                setSpan(ForegroundColorSpan(accent), hit.range.first, hit.range.last + 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            }
            // Apply only to unmarked text; preserve offsets and the learner's own three colours.
            hints.forEach { (range, kind) ->
                val start = range.first
                val end = range.last + 1
                if (getSpans(start, end, BackgroundColorSpan::class.java).isEmpty()) {
                    val style = when (kind) {
                        SentenceStructure.Kind.Clause -> UnderlineSpan()
                        SentenceStructure.Kind.Logic -> android.text.style.StyleSpan(android.graphics.Typeface.BOLD)
                        SentenceStructure.Kind.Aside -> android.text.style.StyleSpan(android.graphics.Typeface.ITALIC)
                    }
                    setSpan(style, start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                    setSpan(ForegroundColorSpan(secondary), start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                }
            }
        }
    }
    val yOffset = remember { IntArray(1) }
    val lastLocated = remember(passage) { intArrayOf(-1) }
    AndroidView(modifier = Modifier.fillMaxWidth().testTag("passage").onPlaced {
        yOffset[0] = it.positionInParent().y.toInt()
    }, factory = { context ->
        TextView(context).apply {
            setTextIsSelectable(true)
            setOnTouchListener { view, event ->
                if (event.actionMasked == MotionEvent.ACTION_UP && event.eventTime - event.downTime < 240 && !hasSelection()) {
                    val at = (view as TextView).getOffsetForPosition(event.x, event.y)
                    blanks.firstOrNull { at in it.first }?.let { view.performClick(); currentPick.value(it.second) }
                    val hit = currentHits.value.firstOrNull { at in it.range }
                    if (hit != null) selectHit.value(hit) else currentMarks.value.firstOrNull { mark ->
                        at + passage.offset in mark.num("start").toInt() until mark.num("end").toInt()
                    }?.let { edited = it }
                }
                false
            }
            setLineSpacing(0f, 1.28f)
            typeface = android.graphics.Typeface.SERIF
            customSelectionActionModeCallback = object : ActionMode.Callback {
                override fun onCreateActionMode(mode: ActionMode, menu: Menu): Boolean {
                    menu.add(0, 71, 0, "查词 / 标注").setShowAsAction(MenuItem.SHOW_AS_ACTION_IF_ROOM)
                    return true
                }
                override fun onPrepareActionMode(mode: ActionMode, menu: Menu) = false
                override fun onActionItemClicked(mode: ActionMode, item: MenuItem): Boolean {
                    if (item.itemId != 71) return false
                    val from = selectionStart; val to = selectionEnd
                    if (from >= 0 && to > from) handleSelection.value(from until to)
                    mode.finish()
                    return true
                }
                override fun onDestroyActionMode(mode: ActionMode) = Unit
            }
        }
    }, update = { view ->
        view.setTextColor(color); view.textSize = 17f * scale
        if (view.tag !== formatted) { view.text = formatted; view.tag = formatted }
        if (destination != null && destination in passage.text.indices && lastLocated[0] != destination) {
            lastLocated[0] = destination
            view.doOnLayout {
                view.post {
                    view.layout?.let { layout -> currentLocate.value(yOffset[0] + layout.getLineTop(layout.getLineForOffset(destination))) }
                }
            }
        }
    })
    if (showChunks) selectedHit?.let { hit ->
        val chunk = hit.entry
        val sentence = hit.sentence(passage.text)
        AlertDialog(onDismissRequest = { selectedHit = null },
            title = { Text(chunk.expr + " · " + chunk.label) },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("常见义：" + chunk.common)
                    Text("考场高频义：" + chunk.meaning, color = MaterialTheme.colorScheme.primary)
                    Text("例句：" + chunk.example)
                    Text("原句：" + sentence)
                }
            },
            confirmButton = { TextButton({
                model.collect(chunk.expr, sentence, chunk.definition, chunk.label)
                selectedHit = null
            }) { Text("带原句收入词本") } },
            dismissButton = { TextButton({ selectedHit = null }) { Text("关闭") } })
    }
    edited?.let { row ->
        var note by remember(row) { mutableStateOf(row.str("note")) }
        AlertDialog(onDismissRequest = { edited = null }, title = { Text("编辑摘抄") }, text = {
            Column {
                Text(row.str("text").take(160))
                OutlinedTextField(note, { note = it.take(4000) }, label = { Text("批注") })
                Text("选择颜色保存", style = MaterialTheme.typography.labelSmall)
                Row {
                    listOf("yellow" to "黄", "blue" to "蓝", "green" to "绿").forEach { (color, label) ->
                        TextButton({ model.editMark(row, note, color, false); edited = null }) { Text(label) }
                    }
                }
            }
        }, confirmButton = { TextButton({ model.editMark(row, note, row.str("color"), false); edited = null }) { Text("保存") } },
            dismissButton = { TextButton({ model.editMark(row, note, row.str("color"), true); edited = null }) { Text("删除标注") } })
    }
    selection?.let { range ->
        val quote = passage.text.substring(range)
        val definition by produceState<String?>(null, quote) { value = model.lookup(quote.trim()).meaning }
        val speak = rememberPronounce(model)
        var note by remember(range) { mutableStateOf("") }
        AlertDialog(onDismissRequest = { selection = null },
            title = { Text("查词与标注") }, text = {
                Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(quote.take(500))
                    Text(definition?.ifBlank { "本地暂无释义，收入词本后可补充。" } ?: "查找本地词书…")
                    Row {
                        if (quote.length <= 160) TextButton({ speak(quote.trim()) }) { Text("发音") }
                        TextButton({ model.collect(quote.trim(), sentenceAround(passage.text, range)); selection = null },
                            enabled = quote.length <= 160) { Text("收入词本") }
                    }
                    OutlinedTextField(note, { note = it.take(4000) }, label = { Text("批注") })
                }
            }, confirmButton = {
                Row {
                    listOf("yellow" to "黄", "green" to "绿", "blue" to "蓝").forEach { (colorKey, caption) ->
                        TextButton({ model.annotate(passage, range.first, range.last + 1, colorKey, note, target); selection = null }) { Text(caption) }
                    }
                }
            })
    }
}

@Composable
internal fun PaperImage(model: FolioModel, name: String, load: (() -> Unit)? = model::retryImages) {
    val revision by model.imageRevision.collectAsStateWithLifecycle()
    val bitmap by produceState<androidx.compose.ui.graphics.ImageBitmap?>(null, name, revision) {
        value = withContext(Dispatchers.IO) {
            model.repository.figure(name)?.let { BitmapFactory.decodeFile(it.path)?.asImageBitmap() }
        }
    }
    if (bitmap == null) {
        if (load != null) TextButton(load) { Text("加载题图") } else Text("读取本地题图…")
    }
    val image = bitmap ?: return
    var enlarge by rememberSaveable(name) { mutableStateOf(false) }
    Image(image, "真题附图", Modifier.fillMaxWidth().aspectRatio(image.width.toFloat() / image.height)
        .clickable(onClickLabel = "放大题图") { enlarge = true }, contentScale = ContentScale.Fit)
    if (enlarge) Dialog(onDismissRequest = { enlarge = false }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        var zoom by remember { mutableFloatStateOf(1f) }
        var pan by remember { mutableStateOf(Offset.Zero) }
        fun reset() { pan = Offset.Zero; zoom = 1f }
        Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.surface) {
            Column(Modifier.fillMaxSize().safeDrawingPadding()) {
                BoxWithConstraints(Modifier.weight(1f).fillMaxWidth().clipToBounds()) {
                    val width = constraints.maxWidth.toFloat()
                    val height = constraints.maxHeight.toFloat()
                    val fit = minOf(width / image.width, height / image.height)
                    val transform = rememberTransformableState { centroid, factor, delta, _ ->
                        val previous = zoom
                        zoom = (zoom * factor).coerceIn(1f, 6f)
                        val anchor = if (centroid == Offset.Unspecified) Offset.Zero else centroid - Offset(width / 2, height / 2)
                        val shifted = anchor + (pan - anchor) * (zoom / previous) + delta
                        val x = ((image.width * fit * zoom - width) / 2).coerceAtLeast(0f)
                        val y = ((image.height * fit * zoom - height) / 2).coerceAtLeast(0f)
                        pan = Offset(shifted.x.coerceIn(-x, x), shifted.y.coerceIn(-y, y))
                    }
                    Image(image, "放大的真题附图", Modifier.fillMaxSize()
                        .pointerInput(Unit) { detectTapGestures(onDoubleTap = { if (zoom > 1f) reset() else zoom = 2.5f }) }
                        .transformable(transform)
                        .graphicsLayer { scaleX = zoom; scaleY = zoom; translationX = pan.x; translationY = pan.y },
                        contentScale = ContentScale.Fit)
                }
                Row(Modifier.fillMaxWidth().padding(12.dp), verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween) {
                    TextButton({ if (zoom > 1f) reset() else zoom = 2.5f }) { Text(if (zoom > 1f) "还原" else "放大") }
                    Text("双指缩放 · 拖动查看", style = MaterialTheme.typography.labelMedium)
                    TextButton({ enlarge = false }) { Text("关闭") }
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Subjective(paper: String, part: Part, records: Map<String, JsonObject>, model: FolioModel) {
    val state = rememberLazyListState()
    val target by model.targetQuestion.collectAsStateWithLifecycle()
    LaunchedEffect(target) {
        val index = part.items.indexOfFirst { it.uid == target }
        if (index >= 0) state.scrollToItem(index)
        model.targetQuestion.value = ""
    }
    val typing = keyboardVisible()
    LazyColumn(Modifier.widthIn(max = 780.dp).fillMaxWidth().navigationBarsPadding().imePadding(), state = state,
        contentPadding = PaddingValues(top = 4.dp, bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        items(part.items, key = { it.uid }) { question ->
            val record = records[question.uid]
            var draft by rememberSaveable(paper, question.uid) { mutableStateOf(record?.str("draft").orEmpty()) }
            var checks by rememberSaveable(paper, question.uid) {
                mutableStateOf(record?.items("rubric_checks").orEmpty().mapNotNull { (it as? JsonPrimitive)?.intOrNull }.toIntArray())
            }
            var reference by rememberSaveable(paper, question.uid) { mutableStateOf(false) }
            var promptOpen by rememberSaveable(paper, question.uid) { mutableStateOf(draft.isBlank()) }
            LaunchedEffect(typing) { if (typing) promptOpen = false }
            StudyCard {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("第 ${question.number} 题", Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
                    TextButton({ promptOpen = !promptOpen }) { Text(if (promptOpen) "收起题目" else "查看题目") }
                }
                if (promptOpen) {
                    Text(question.stem)
                    question.images.forEach { PaperImage(model, it) }
                }
                OutlinedTextField(draft, {
                    draft = it
                    model.saveDraft(question, draft, checks.toSet())
                }, label = { Text("我的作答") }, modifier = Modifier.fillMaxWidth().testTag("draft"), minLines = if (typing) 3 else 5, maxLines = if (typing) 6 else 12)
                Text("${Regex("\\S+").findAll(draft).count()} 词 · ${draft.length} 字符")
                listOf("回应题目要求", "表达准确、连贯", "检查拼写和标点").forEachIndexed { index, title ->
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(index in checks, {
                            checks = ((checks.toSet() - index) + if (it) setOf(index) else emptySet()).toIntArray()
                            model.saveDraft(question, draft, checks.toSet())
                        })
                        Text(title)
                    }
                }
                FlowRow(Modifier.padding(vertical = 6.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Button({ model.saveDraft(question, draft, checks.toSet(), true) }, enabled = draft.isNotBlank()) { Text("完成练习") }
                    if (question.explanation.isNotBlank()) TextButton({ reference = !reference }) { Text("参考作答") }
                }
                if (reference) Text(question.explanation)
            }
        }
    }
}
