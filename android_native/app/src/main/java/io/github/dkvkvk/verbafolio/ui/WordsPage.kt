package io.github.dkvkvk.verbafolio.ui

import androidx.core.content.edit

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.dkvkvk.verbafolio.data.*
import io.github.dkvkvk.verbafolio.domain.*
import kotlinx.coroutines.*
import kotlinx.serialization.json.*

private val methods = listOf("卡片", "释义", "拼写", "听写")
internal const val DUE = "到期"
internal const val WRONG = "错词"

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun WordsPage(model: FolioModel) {
    val words by model.bookWords.collectAsStateWithLifecycle()
    val title by model.bookTitle.collectAsStateWithLifecycle()
    val id by model.book.collectAsStateWithLifecycle()
    val archive by model.archive.collectAsStateWithLifecycle()
    val request by model.studyRequest.collectAsStateWithLifecycle()
    val loading by model.loadingBook.collectAsStateWithLifecycle()
    val failed by model.bookFailure.collectAsStateWithLifecycle()
    val immersive by model.vocabImmersive.collectAsStateWithLifecycle()
    val snapshot = archive.obj("snapshot")
    val saved = snapshot.rows("vocabulary")
    val synced = snapshot.obj("vocab_study").obj("book_progress").obj(id)
    val now by produceState(System.currentTimeMillis() / 1000) {
        while (true) { delay(60000); value = System.currentTimeMillis() / 1000 }
    }
    val due = remember(snapshot, now) { Vocabulary.queue(snapshot, now) }
    val wrong = remember(snapshot) { Vocabulary.mistakes(snapshot) }
    var sheet by rememberSaveable { mutableStateOf("") }
    var mode by rememberSaveable { mutableStateOf(model.prefs.getString("word-mode", "卡片").orEmpty()) }
    var chapter by rememberSaveable(id) { mutableIntStateOf(model.prefs.getInt("chapter-$id", 1)) }
    val count = (words.size + Vocabulary.CHAPTER - 1) / Vocabulary.CHAPTER
    val review = mode == DUE || mode == WRONG
    val chapters = count.coerceAtLeast(1)
    val safeChapter = chapter.coerceIn(1, chapters)
    val cursor = "word-position-$id-$safeChapter"
    var index by rememberSaveable(id, safeChapter, review) { mutableIntStateOf(if (review) 0 else model.prefs.getInt(cursor, 0)) }
    var round by rememberSaveable { mutableIntStateOf(0) }
    val speak = rememberPronounce(model)
    val scroll = rememberScrollState()
    val busy by model.reviewing.collectAsStateWithLifecycle()

    fun change(value: String) {
        if (value in methods) model.prefs.edit { putString("word-mode", value) }
        mode = value
        if (value == DUE || value == WRONG) index = 0
        round++
    }
    fun resume() = change(model.prefs.getString("word-mode", "卡片") ?: "卡片")
    fun go(number: Int) {
        chapter = number.coerceIn(1, chapters)
        model.prefs.edit { putInt("chapter-$id", chapter) }
        model.chapter(id, chapter)
        sheet = ""
        if (review) resume()
    }
    LaunchedEffect(request) {
        if (request.isNotBlank()) {
            when (request) {
                "继续" -> resume()
                "词本" -> sheet = "词本"
                else -> change(request)
            }
            model.studyRequest.value = ""
        }
    }
    LaunchedEffect(id, synced.num("chapter_at"), count) {
        val remote = synced.num("chapter").toInt()
        if (remote in 1..count) {
            chapter = remote
            model.prefs.edit { putInt("chapter-$id", remote) }
        }
    }
    BackHandler(immersive && sheet.isEmpty()) { model.vocabImmersive.value = false }
    BackHandler(review && !immersive && sheet.isEmpty()) { resume() }

    if (sheet == "词块") AlertDialog(onDismissRequest = { sheet = "" },
        title = { Text("熟词僻义与搭配") },
        text = { Text("从常见义到考场义，按章节离线练习。") },
        confirmButton = { TextButton({ sheet = ""; model.studyChunks("卡片") }) { Text("闪卡速刷") } },
        dismissButton = { TextButton({ sheet = ""; model.studyChunks("释义") }) { Text("释义测验") } })

    val chapterWords = remember(words, safeChapter) { words.drop((safeChapter - 1) * Vocabulary.CHAPTER).take(Vocabulary.CHAPTER) }
    // Hold the queue stable after a rating removes the current word from the live due list.
    val queue by produceState<List<Word>?>(null, mode, round, id) {
        value = when (mode) {
            DUE -> due
            WRONG -> withContext(Dispatchers.IO) {
                val choices = (words + saved.map { it.word() }).associateBy { Practice.wordKey(it.term) }
                val offline = if (wrong.any { it !in choices }) model.assets.localDictionary() else emptyMap()
                wrong.map { choices[it] ?: offline[it] ?: Word(it, "") }
            }
            else -> emptyList()
        }
    }
    val pool = if (review) queue.orEmpty() else chapterWords
    val current = if (review) index else index.coerceIn(0, pool.lastIndex.coerceAtLeast(0))
    val word = pool.getOrNull(current)
    val savedByTerm = remember(saved) { saved.associateBy { Practice.wordKey(it.str("term")) } }
    val entry = word?.let { savedByTerm[Practice.wordKey(it.term)] }
    LaunchedEffect(word?.term, mode, safeChapter) { scroll.scrollTo(0) }

    fun next() {
        if (busy) return
        if (!review && current >= pool.lastIndex) {
            sheet = "小结"
            return
        }
        index = current + 1
        if (!review) model.prefs.edit { putInt(cursor, index) }
    }

    Column(
        Modifier.fillMaxSize().imePadding(),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        // Minimal single-row top bar: keeps focus on the word card itself
        Column(Modifier.widthIn(max = 660.dp).fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                when {
                    immersive -> TextButton({ model.vocabImmersive.value = false }, Modifier.testTag("vocab-exit-immersive")) {
                        Text("← 退出专注")
                    }
                    review -> TextButton({ resume() }) { Text("← 返回背词") }
                    else -> TextButton(
                        onClick = { sheet = "词书中心" },
                        modifier = Modifier.weight(1f).testTag("vocab-menu"),
                        contentPadding = PaddingValues(horizontal = 6.dp, vertical = 4.dp),
                    ) {
                        Text(
                            title,
                            style = MaterialTheme.typography.titleMedium,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                        Text(" ▾")
                    }
                }
                if (immersive || review) {
                    Text(
                        if (review) (if (mode == DUE) "到期复习" else "错词重练") else "$title · 第 $safeChapter 章",
                        style = MaterialTheme.typography.titleSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                }
                if (!immersive) {
                    TextButton(
                        onClick = { model.vocabImmersive.value = true },
                        modifier = Modifier.testTag("vocab-immersive"),
                        contentPadding = PaddingValues(horizontal = 8.dp),
                    ) { Text("专注") }
                }
                if (review || immersive) TextButton(
                    onClick = { sheet = "词书中心" },
                    modifier = Modifier.testTag("vocab-menu"),
                    contentPadding = PaddingValues(horizontal = 8.dp),
                ) { Text("词书") }
            }

            if (loading != null) {
                val fraction by model.bookProgress.collectAsStateWithLifecycle()
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("加载${loading?.name.orEmpty()}…", Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
                    TextButton(model::cancelBook) { Text("取消") }
                }
                if (fraction < 0) LinearProgressIndicator(Modifier.fillMaxWidth())
                else LinearProgressIndicator(progress = { fraction }, modifier = Modifier.fillMaxWidth())
            }
            failed?.let { book ->
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("未能下载${book.name}", Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
                    TextButton({ model.loadBook(book) }) { Text("重试") }
                    TextButton(model::cancelBook) { Text("关闭") }
                }
            }

            // Slim progress bar + numeric counter + single compact mode strip
            if (pool.isNotEmpty() && word != null) {
                val progressFraction by animateFloatAsState(
                    targetValue = (current + 1f) / pool.size,
                    animationSpec = tween(220),
                    label = "word-progress",
                )
                Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        if (review || immersive) "${current + 1} / ${pool.size}" else "第 $safeChapter 章 · ${current + 1} / ${pool.size}",
                        style = MaterialTheme.typography.labelLarge,
                        fontFamily = FontFamily.Monospace,
                        color = MaterialTheme.colorScheme.primary,
                    )
                    Spacer(Modifier.weight(1f))
                    Text(
                        if (review) "本轮待练 ${pool.size} 词" else "已掌握 ${synced.items("learned").size} / ${words.size}",
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                LinearProgressIndicator(
                    progress = { progressFraction },
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp).height(4.dp).clip(RoundedCornerShape(2.dp)),
                    trackColor = MaterialTheme.colorScheme.surfaceVariant,
                )
            }
            if (!review && !immersive) {
                Row(
                    Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 4.dp),
                    horizontalArrangement = Arrangement.spacedBy(7.dp),
                ) {
                    methods.forEach { item ->
                        FilterChip(
                            selected = mode == item,
                            onClick = { if (mode != item) change(item) },
                            label = { Text(item) },
                            modifier = Modifier.height(34.dp),
                        )
                    }
                }
            }
        }

        // Main flashcard canvas occupies the full remaining viewport cleanly
        Box(
            Modifier.weight(1f).widthIn(max = 660.dp).fillMaxWidth().padding(horizontal = 16.dp),
            contentAlignment = Alignment.Center,
        ) {
            when {
                review && queue == null || !review && words.isEmpty() && loading != null ->
                    LinearProgressIndicator(Modifier.fillMaxWidth())
                !review && words.isEmpty() -> StudyCard {
                    Text("词书尚未加载。下载一本后，即可离线学习。")
                    Button({ sheet = "词书" }) { Text("选择词书") }
                }
                word == null -> StudyCard {
                    Text(if (current > 0) "本轮已完成" else if (mode == WRONG) "没有待重练的错词。" else "目前没有到期词卡。",
                        style = MaterialTheme.typography.titleMedium)
                    Button({ resume() }) { Text("继续背词") }
                }
                else -> key(id, mode, round, safeChapter, current, word.term) {
                    WordPractice(
                        model = model,
                        word = word,
                        entry = entry,
                        words = words,
                        mode = mode,
                        number = current + 1,
                        count = pool.size,
                        scroll = scroll,
                        speak = speak,
                        next = ::next,
                    )
                }
            }
        }

        // Quiet bottom quick-access bar for Due / Wrong / Notebook (hidden in immersive focus mode)
        if (!review && !immersive) {
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            Row(
                Modifier.widthIn(max = 660.dp).fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp),
                horizontalArrangement = Arrangement.SpaceEvenly,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                TextButton({ change(DUE) }) { Text("到期 ${due.size}") }
                TextButton({ change(WRONG) }) { Text("错词 ${wrong.size}") }
                TextButton({ sheet = "词本" }) { Text("个人词本") }
            }
        }
    }

    if (sheet.isNotBlank() && sheet != "词块") {
        ModalBottomSheet(
            onDismissRequest = { sheet = "" },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = MaterialTheme.colorScheme.surface,
        ) {
            Column(
                Modifier.fillMaxWidth().imePadding().padding(horizontal = 18.dp).padding(bottom = 20.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                when (sheet) {
                    "词书中心" -> Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text("词书与学习工具", style = MaterialTheme.typography.titleLarge)
                        Text("$title · 第 $safeChapter / $chapters 章 · 共 ${words.size} 词",
                            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                        ListItem(
                            headlineContent = { Text("切换词书") },
                            supportingContent = { Text("核心词表、四六级/考研大纲词书与离线词库") },
                            trailingContent = { Text("›") },
                            modifier = Modifier.clickable { sheet = "词书" },
                        )
                        ListItem(
                            headlineContent = { Text("选择章节") },
                            supportingContent = { Text("当前第 $safeChapter 章，按 20 词分章学习") },
                            trailingContent = { Text("›") },
                            modifier = Modifier.clickable(enabled = count > 0) { sheet = "章节" },
                        )
                        ListItem(
                            headlineContent = { Text("熟词僻义与搭配") },
                            supportingContent = { Text("485 条真题熟词僻义与固定搭配闪卡 / 测验") },
                            trailingContent = { Text("›") },
                            modifier = Modifier.clickable { sheet = "词块" },
                        )
                        ListItem(
                            headlineContent = { Text("真题高频词") },
                            supportingContent = { Text("按历年真题考频生成定向词单") },
                            trailingContent = { Text("›") },
                            modifier = Modifier.clickable { sheet = "考频" },
                        )
                        ListItem(
                            headlineContent = { Text("个人词本") },
                            supportingContent = { Text("生词管理、标签筛选与新增词条（共 ${saved.size} 词）") },
                            trailingContent = { Text("›") },
                            modifier = Modifier.clickable { sheet = "词本" },
                        )
                        ListItem(
                            headlineContent = { Text("导出 Anki TSV") },
                            supportingContent = { Text("将个人词本与熟词僻义导出为制表符词卡") },
                            trailingContent = { Text("›") },
                            modifier = Modifier.clickable { sheet = "导出" },
                        )
                    }
                    "考频" -> ExamFrequency(model, snapshot) { sheet = "" }
                    "导出" -> Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState())) { ExamExportPanel(model, archive, anki = true) }
                    "词书" -> BookChooser(model) { model.loadBook(it); sheet = "" }
                    "词本" -> WordNotebook(model, saved) { sheet = "" }
                    "章节" -> {
                        Text("选择章节", style = MaterialTheme.typography.titleLarge)
                        val state = rememberLazyListState((safeChapter - 1).coerceAtLeast(0))
                        val learned = synced.items("learned").map { it.jsonPrimitive.content }.toSet()
                        LazyColumn(state = state) {
                            items(count, key = { "$id:chapter:$it" }) { i ->
                                val start = i * Vocabulary.CHAPTER
                                val rows = words.subList(start, minOf(start + Vocabulary.CHAPTER, words.size))
                                ListItem(
                                    headlineContent = { Text("第 ${i + 1} 章") },
                                    supportingContent = { Text(rows.first().term + " — " + rows.last().term) },
                                    trailingContent = { Text("${rows.count { Practice.wordKey(it.term) in learned }} / ${rows.size}") },
                                    modifier = Modifier.clickable { go(i + 1) },
                                )
                            }
                        }
                    }
                    "小结" -> {
                        Text("第 $safeChapter 章已完成", style = MaterialTheme.typography.titleLarge)
                        Text("本章练习 ${chapterWords.size} 词，错词会加入复习队列。")
                        if (safeChapter < count) Button({ go(safeChapter + 1) }, Modifier.fillMaxWidth()) { Text("下一章") }
                        OutlinedButton({
                            index = 0; round++
                            model.prefs.edit { putInt(cursor, 0) }
                            sheet = ""
                        }, Modifier.fillMaxWidth()) { Text("再练一遍") }
                        TextButton({ sheet = "章节" }) { Text("查看章节进度") }
                    }
                }
            }
        }
    }
}

@Composable
private fun WordPractice(
    model: FolioModel,
    word: Word,
    entry: JsonObject?,
    words: List<Word>,
    mode: String,
    number: Int,
    count: Int,
    scroll: androidx.compose.foundation.ScrollState,
    speak: (String) -> Unit,
    next: () -> Unit,
) {
    var typed by rememberSaveable { mutableStateOf("") }
    var revealed by rememberSaveable { mutableStateOf(false) }
    var choice by rememberSaveable { mutableStateOf("") }
    var result by rememberSaveable { mutableStateOf<Boolean?>(null) }
    val busy by model.reviewing.collectAsStateWithLifecycle()
    val focus = LocalFocusManager.current
    val spelling = mode == "拼写" || mode == "听写"
    val choiceMode = mode == "释义" && word.meaning.isNotBlank() && words.size > 1
    val flashcardMode = !spelling && !choiceMode
    val pulse = touchPulse(model)
    val diff = remember(typed) { if (spelling) Listening.spelling(word.term, typed) else null }
    val context = entry?.rows("contexts")?.firstOrNull()
    val chunk = remember(word, words) {
        if (model.book.value == CHUNK_BOOK && mode != DUE && mode != WRONG)
            model.chunks.entries.firstOrNull { it.expr == word.term } else null
    }
    val prompt = word.meaning.ifBlank { "可在个人词本补充释义" }
    fun rate(ok: Boolean) {
        if (result != null || busy) return
        focus.clearFocus()
        pulse()
        result = ok
        model.review(word, ok, typed.length, diff, mode)
    }
    val dragX = remember(word.term) { Animatable(0f) }
    val dragScope = rememberCoroutineScope()
    val swipe = if (!flashcardMode || busy) Modifier else
        Modifier
            .graphicsLayer {
                translationX = dragX.value
                rotationZ = (dragX.value / 42f).coerceIn(-7f, 7f)
            }
            .pointerInput(word.term, revealed, result, busy) {
                var total = 0f
                detectHorizontalDragGestures(
                    onDragStart = { total = 0f },
                    onDragCancel = {
                        dragScope.launch { dragX.animateTo(0f, spring(dampingRatio = 0.72f, stiffness = Spring.StiffnessMedium)) }
                    },
                    onDragEnd = {
                        val delta = total
                        dragScope.launch { dragX.animateTo(0f, spring(dampingRatio = 0.72f, stiffness = Spring.StiffnessMedium)) }
                        if (kotlin.math.abs(delta) > 70.dp.toPx()) {
                            if (result != null && !busy) { pulse(); next() }
                            else if (revealed) rate(delta > 0) else { pulse(); revealed = true }
                        }
                    },
                ) { _, delta ->
                    total += delta
                    val offset = total.coerceIn(-180.dp.toPx(), 180.dp.toPx())
                    dragScope.launch { dragX.snapTo(offset) }
                }
            }

    Column(
        Modifier.fillMaxSize().padding(vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        // Centered card stage (scrollable on small displays / IME)
        Box(
            Modifier.weight(1f).fillMaxWidth().verticalScroll(scroll),
            contentAlignment = if (flashcardMode) Alignment.Center else Alignment.TopCenter,
        ) {
            val tapFlip = if (flashcardMode && !revealed) {
                Modifier.clickable { pulse(); revealed = true }
            } else {
                Modifier
            }
            StudyCard(swipe.then(tapFlip).fillMaxWidth()) {
                Row(
                    Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    if (!spelling || result != null) {
                        if (entry == null) TextButton({
                            if (chunk == null) model.collect(word.term)
                            else model.collect(chunk.expr, definition = chunk.definition, tag = chunk.label)
                        }, contentPadding = PaddingValues(horizontal = 8.dp)) { Text("☆ 收入词本") }
                        else Surface(shape = RoundedCornerShape(8.dp), color = MaterialTheme.colorScheme.surfaceVariant) {
                            Text("★ 已收录", modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                                style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                    Spacer(Modifier.weight(1f))
                    TextButton({ speak(word.term) }, contentPadding = PaddingValues(horizontal = 8.dp)) { Text("♫ 听发音") }
                }

                when {
                    spelling -> {
                        if (mode == "听写") {
                            LaunchedEffect(Unit) { if (result == null) speak(word.term) }
                            Text(if (result == null) "听发音，写单词" else prompt, style = MaterialTheme.typography.titleMedium)
                        } else Text(prompt, style = MaterialTheme.typography.titleMedium)
                        OutlinedTextField(
                            typed,
                            { if (result == null) typed = it.take(160) },
                            modifier = Modifier.fillMaxWidth(),
                            singleLine = true,
                            readOnly = result != null,
                            label = { Text("输入英文") },
                            shape = RoundedCornerShape(12.dp),
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Ascii, autoCorrectEnabled = false, imeAction = ImeAction.Done),
                            keyboardActions = KeyboardActions(onDone = { if (typed.isNotBlank()) rate(diff?.errors == 0) }),
                        )
                        if (result == null) Button(
                            { rate(diff?.errors == 0) },
                            enabled = typed.isNotBlank() && !busy,
                            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                        ) { Text("核对拼写") }
                        else SpellingFeedback(checkNotNull(diff), word.term)
                    }
                    choiceMode -> {
                        WordHeroHeader(word, compact = true)
                        val answers = remember(word, words) {
                            val random = kotlin.random.Random(word.term.hashCode())
                            (listOf(word.meaning) + words.shuffled(random).asSequence().map(Word::meaning)
                                .filter { it.isNotBlank() && it != word.meaning }.distinct().take(3)).shuffled(random)
                        }
                        answers.forEach { option ->
                            val selected = choice == option
                            val correct = result != null && option == word.meaning
                            val background = when {
                                correct -> MaterialTheme.colorScheme.secondaryContainer
                                selected -> MaterialTheme.colorScheme.errorContainer
                                else -> MaterialTheme.colorScheme.background
                            }
                            Surface(
                                onClick = { if (result == null && !busy) { choice = option; rate(option == word.meaning) } },
                                modifier = Modifier.fillMaxWidth(),
                                color = background,
                                shape = RoundedCornerShape(12.dp),
                            ) {
                                Text(
                                    (if (correct) "✓ " else if (selected) "✗ " else "") + option,
                                    Modifier.padding(horizontal = 14.dp, vertical = 13.dp),
                                )
                            }
                        }
                    }
                    else -> {
                        Spacer(Modifier.height(10.dp))
                        WordHeroHeader(word, compact = false)
                        Spacer(Modifier.height(6.dp))
                        AnimatedContent(
                            targetState = revealed,
                            transitionSpec = { fadeIn(tween(180)) togetherWith fadeOut(tween(110)) },
                            label = "flashcard-reveal",
                        ) { shown ->
                            Column(
                                Modifier.fillMaxWidth(),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                if (!shown) {
                                    if (context != null) Surface(
                                        shape = RoundedCornerShape(12.dp),
                                        color = MaterialTheme.colorScheme.surfaceVariant,
                                        modifier = Modifier.fillMaxWidth(),
                                    ) {
                                        Text(
                                            context.str("sentence"),
                                            modifier = Modifier.fillMaxWidth().padding(12.dp),
                                            maxLines = 4,
                                            overflow = TextOverflow.Ellipsis,
                                            style = MaterialTheme.typography.bodyMedium,
                                        )
                                    }
                                    Text(
                                        "点击词卡或下方按钮查看释义",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                } else {
                                    Surface(
                                        shape = RoundedCornerShape(14.dp),
                                        color = MaterialTheme.colorScheme.surfaceVariant,
                                        modifier = Modifier.fillMaxWidth(),
                                    ) {
                                        Text(
                                            prompt,
                                            modifier = Modifier.padding(16.dp),
                                            style = MaterialTheme.typography.titleMedium,
                                            textAlign = TextAlign.Center,
                                        )
                                    }
                                    if (context != null) {
                                        Text(
                                            context.str("sentence"),
                                            style = MaterialTheme.typography.bodySmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                            maxLines = 3,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                }
                            }
                        }
                        Spacer(Modifier.height(6.dp))
                    }
                }

                if (chunk != null && (result != null || revealed)) {
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = MaterialTheme.colorScheme.surfaceVariant,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text("常见义：" + chunk.common, style = MaterialTheme.typography.bodyMedium)
                            Text("考场义：" + chunk.meaning, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary)
                            Text(chunk.example, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
                if (result != null) {
                    Text(
                        if (result == true) "已掌握，本轮记录已更新" else "已加入错词，10 分钟后再复习",
                        color = if (result == true) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.error,
                        style = MaterialTheme.typography.bodyMedium,
                    )
                    if (context != null) TextButton({ model.openWrong(context) }) { Text("回到原句") }
                }
            }
        }

        // Fixed thumb-zone action dock at bottom of screen
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            when {
                result != null -> {
                    Button(
                        onClick = next,
                        enabled = !busy,
                        modifier = Modifier.fillMaxWidth().heightIn(min = 50.dp),
                        shape = RoundedCornerShape(14.dp),
                    ) { Text(if (number == count) "完成本轮" else "下一词") }
                }
                flashcardMode && !revealed -> {
                    Button(
                        onClick = { pulse(); revealed = true },
                        modifier = Modifier.fillMaxWidth().heightIn(min = 50.dp),
                        shape = RoundedCornerShape(14.dp),
                    ) { Text("显示释义") }
                }
                flashcardMode && revealed -> {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        OutlinedButton(
                            onClick = { rate(false) },
                            enabled = !busy,
                            modifier = Modifier.weight(1f).heightIn(min = 50.dp),
                            shape = RoundedCornerShape(14.dp),
                        ) { Text("还不熟") }
                        Button(
                            onClick = { rate(true) },
                            enabled = !busy,
                            modifier = Modifier.weight(1f).heightIn(min = 50.dp),
                            shape = RoundedCornerShape(14.dp),
                        ) { Text("记得") }
                    }
                    Text(
                        "左滑还不熟 · 右滑记得",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.fillMaxWidth(),
                        textAlign = TextAlign.Center,
                    )
                }
            }
        }
    }
}

@Composable
private fun WordHeroHeader(word: Word, compact: Boolean) {
    Column(
        Modifier.fillMaxWidth().padding(vertical = if (compact) 4.dp else 12.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(
            word.term,
            style = if (compact) MaterialTheme.typography.headlineMedium else MaterialTheme.typography.displaySmall,
            fontWeight = FontWeight.SemiBold,
            textAlign = TextAlign.Center,
        )
        if (word.us.isNotBlank() || word.uk.isNotBlank()) {
            Surface(shape = RoundedCornerShape(10.dp), color = MaterialTheme.colorScheme.surfaceVariant) {
                Text(
                    "/" + word.us.ifBlank { word.uk } + "/",
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp),
                    style = MaterialTheme.typography.labelLarge,
                    fontFamily = FontFamily.Monospace,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

@Composable
private fun SpellingFeedback(diff: Difference, term: String) {
    val error = MaterialTheme.colorScheme.error
    val primary = MaterialTheme.colorScheme.primary
    Surface(shape = RoundedCornerShape(12.dp), color = MaterialTheme.colorScheme.surfaceVariant, modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(buildAnnotatedString {
                diff.edits.forEach { edit ->
                    withStyle(SpanStyle(color = if (edit.matches) primary else error)) {
                        append(edit.expected.ifEmpty { "[+${edit.actual}]" })
                    }
                }
            }, style = MaterialTheme.typography.titleLarge, fontFamily = FontFamily.Monospace)
            if (diff.errors > 0) Text(
                "正确拼写 · $term",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun BookChooser(model: FolioModel, select: (Book?) -> Unit) {
    val all by model.library.resources.collectAsStateWithLifecycle()
    Text("选择词书", style = MaterialTheme.typography.titleLarge)
    Text("打开后自动保存，可在离线管理中批量下载。", style = MaterialTheme.typography.bodySmall)
    TextButton({ model.offline.value = true }) { Text("离线管理") }
    LazyColumn {
        item {
            ListItem(
                headlineContent = { Text("核心词表") },
                trailingContent = { Text("内置") },
                modifier = Modifier.clickable { select(null) },
            )
        }
        items(model.localDecks.value, key = Book::id) { book ->
            ListItem(
                headlineContent = { Text(book.name) },
                trailingContent = { Text("本地") },
                modifier = Modifier.clickable { select(book) },
            )
        }
        items(model.assets.books, key = Book::id) { book ->
            val local = all.any { it.id == "book:" + book.id && it.ready }
            ListItem(
                headlineContent = { Text(book.name) },
                supportingContent = { Text("${book.length} 词") },
                trailingContent = { Text(if (local) "已离线" else "打开") },
                modifier = Modifier.clickable { select(book) },
            )
        }
    }
}
