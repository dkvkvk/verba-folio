package io.github.dkvkvk.verbafolio.ui

import androidx.core.content.edit

import android.app.Application
import android.net.Uri
import android.provider.OpenableColumns
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import io.github.dkvkvk.verbafolio.data.*
import io.github.dkvkvk.verbafolio.data.Assets.Companion.copyBounded
import io.github.dkvkvk.verbafolio.domain.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.*
import kotlinx.serialization.encodeToString
import java.io.ByteArrayOutputStream

internal const val CHUNK_BOOK = "exam-collocations"
data class Progress(val count: Int, val complete: Boolean)

enum class Destination(val label: String) { Today("今日"), Workbench("真题"), Words("背词"), Review("复习"), Settings("我的") }

class FolioModel(app: Application) : AndroidViewModel(app) {
    private val resolver = app.contentResolver
    private val store = LearningStore(app)
    internal val prefs = store.prefs
    val assets = Assets(app)
    val archive = store.data
        .stateIn(viewModelScope, SharingStarted.Eagerly, SyncMerge.empty)
    internal val drill = MutableStateFlow<DrillRound?>(null)
    private var drillTimer: Job? = null
    internal fun startDrill(round: DrillRound) {
        endDrill()
        drill.value = round
        round.deadline?.let { end ->
            drillTimer = viewModelScope.launch {
                delay((end - android.os.SystemClock.elapsedRealtime()).coerceAtLeast(0))
                submitDrill(round)
            }
        }
    }
    internal fun submitDrill(round: DrillRound) {
        if (round !== drill.value || round.saving || round.submitted) return
        round.move(round.index)
        round.saving = true
        run {
            try {
                store.drill(round.rows, round.answers.toMap())
                round.submitted = true
            } finally { round.saving = false }
        }
    }
    internal fun endDrill() { drillTimer?.cancel(); drill.value = null }
    val page = MutableStateFlow(Destination.Today)
    val exam = MutableStateFlow(prefs.getString("exam", "cet6") ?: "cet6")
    // Local navigation state. Do not put filters or caret positions in the study archive.
    internal val studioExam = MutableStateFlow<String?>(null)
    internal var studioCursor: StudioCursor? = null
    val papers = MutableStateFlow(emptyList<PaperHeader>())
    val paper = MutableStateFlow<Paper?>(null)
    val part = MutableStateFlow("")
    val targetQuestion = MutableStateFlow("")
    val loading = MutableStateFlow(false)
    internal val preview = MutableStateFlow<ImportPreview?>(null)
    internal val lastSyncAt = MutableStateFlow(prefs.getLong("last-sync-at", 0))
    internal val cloud = CloudSession(app, viewModelScope, store, lastSyncAt) {
        !loading.value && preview.value == null
    }
    internal val haptics = MutableStateFlow(prefs.getBoolean("touch-feedback", true))
    internal fun touchFeedback(enabled: Boolean) {
        haptics.value = enabled
        prefs.edit { putBoolean("touch-feedback", enabled) }
    }
    val messages = MutableSharedFlow<String>(extraBufferCapacity = 8)
    val repository = PaperRepository(app, assets)
    internal val readings = ReadingLibrary(java.io.File(app.filesDir, "personal-readings"))
    val paperProgress = combine(store.exercises, archive) { exercises, payload ->
        val records = payload.obj("web_records")
        val tasks = records.rows("compositions").filter { it.num("completed_at") > 0 }.groupBy { it.str("paper_key") }
        exercises.associate { row ->
            val count = row.choices().values.count { it.isNotEmpty() } + tasks[row.paper].orEmpty().size
            row.paper to Progress(count, count == repository.header(row.paper)?.count && row.graded().isNotEmpty())
        }
    }.flowOn(Dispatchers.Default).stateIn(viewModelScope, SharingStarted.Eagerly, emptyMap())
    val offline = MutableStateFlow(false)
    val plugins = PluginStore(app, prefs, assets)
    val pluginCenterOpen = MutableStateFlow(false)
    val openPluginId = MutableStateFlow<String?>(null)
    val pendingStudioTask = MutableStateFlow<String?>(null)
    val vocabImmersive = MutableStateFlow(false)
    val library = LibraryState(viewModelScope, app, assets, repository) { messages.tryEmit(it) }
    val opening = MutableStateFlow<PaperHeader?>(null)
    val failedPaper = MutableStateFlow<PaperHeader?>(null)
    val imageRevision = MutableStateFlow(0)
    val graded = MutableStateFlow(emptySet<String>())
    val redoUid = MutableStateFlow("")
    val markTarget = MutableStateFlow<Int?>(null)
    val studyRequest = MutableStateFlow("")
    val bookFailure = MutableStateFlow<Book?>(null)
    val reviewing = MutableStateFlow(false)
    var focusedUid = ""
    val submitting = MutableStateFlow(false)
    val loadingBook = MutableStateFlow<Book?>(null)
    val bookProgress = MutableStateFlow(-1f)
    private val saveLock = kotlinx.coroutines.sync.Mutex()
    val theme = MutableStateFlow(prefs.getString("palette", "indigo") ?: "indigo")
    val mode = MutableStateFlow(prefs.getString("appearance", "system") ?: "system")
    val scale = MutableStateFlow(prefs.getFloat("reading-scale", 1f))
    internal val tourOpen = MutableStateFlow(prefs.getInt("tour-version", 0) < 1)
    internal fun openTour() {
        page.value = Destination.Today
        tourOpen.value = true
    }
    internal fun dismissTour() {
        tourOpen.value = false
        prefs.edit { putInt("tour-version", 1) }
    }
    val book = MutableStateFlow(Vocabulary.CORE)
    val bookWords = MutableStateFlow(emptyList<Word>())
    val bookTitle = MutableStateFlow("核心词表")
    val countdown = MutableStateFlow(prefs.getString("exam-date-${exam.value}", "") ?: "")
    val goal = MutableStateFlow(prefs.getInt("daily-goal", 20))
    val gist = MutableStateFlow(prefs.getString("gist", "") ?: "")
    val audioBase = MutableStateFlow(prefs.getString("audio-base", "") ?: "")
    private fun previousPaper(exam: String) = prefs.getString("paper-$exam", null)
        ?: prefs.getString("paper", "").orEmpty().takeIf { prefs.getString("paper-exam", exam) == exam }.orEmpty()
    val lastPaper = MutableStateFlow(previousPaper(exam.value))
    internal val studyPoint = MutableStateFlow(StudyPoint.read(prefs.getString("position-" + exam.value, null)))
    val player = ListeningSession(app, viewModelScope)
    val track = MutableStateFlow<Track?>(null)
    val resolvingTrack = MutableStateFlow(false)
    val cues = MutableStateFlow<List<AudioCue>>(emptyList())
    val nodes = MutableStateFlow(emptyList<String>())
    val cached = MutableStateFlow<String?>(null)
    val draftChoices = MutableStateFlow(emptyMap<String, String>())
    val updateState = MutableStateFlow<UpdateUiState>(UpdateUiState.Idle)
    private var updateJob: Job? = null
    private var currentLoad: Job? = null
    private var trackLoad: Job? = null
    private var libraryLoad: Job? = null
    private val pendingDrafts = mutableMapOf<String, Job>()

    internal val hall = ExamController(this, store, viewModelScope)
    internal val rounds = RoundController(this, store, viewModelScope)
    internal val examAssets = ExamAssets(assets)
    internal val chunks by lazy { Collocations.parse(assets.asset("collocations.json")) }
    internal fun studyChunks(mode: String) {
        cancelBook()
        libraryLoad = run {
            val words = withContext(Dispatchers.Default) { chunks.entries.map { Word(it.expr, it.meaning) } }
            bookWords.value = words
            bookTitle.value = "熟词僻义与搭配"
            book.value = CHUNK_BOOK
            startWords(mode)
        }
    }
    internal val localDecks = MutableStateFlow(runCatching {
        Json.decodeFromString<List<Book>>(prefs.getString("exam-decks", "[]") ?: "[]")
    }.getOrDefault(emptyList()))

    internal fun buildDeck(exam: String, rows: List<ExamTerm>) {
        run {
            val deck = withContext(Dispatchers.IO) {
                examAssets.saveDeck(examName(exam)+" · 真题高频 "+rows.size,rows)
            }
            localDecks.value = listOf(deck) + localDecks.value.filterNot { it.id == deck.id }
            prefs.edit { putString("exam-decks",Json.encodeToString(localDecks.value)) }
            loadBook(deck)
            startWords("卡片")
        }
    }

    internal fun collectDeck(rows: List<ExamTerm>) {
        run {
            store.collectTerms(rows)
            messages.tryEmit("已收入 "+rows.size+" 个高频词，保留原有学习进度。")
        }
    }

    init {
        refreshList()
        hall.restore()
        viewModelScope.launch {
            archive.drop(1).collect { cloud.changed() }
        }
        viewModelScope.launch {
            CloudDevice.backgroundChanges.filter { it > 0 }.collect {
                lastSyncAt.value = prefs.getLong("last-sync-at", 0)
                cloud.backgroundChanged()
            }
        }
        viewModelScope.launch(Dispatchers.Default) {
            combine(archive, exam, countdown, goal) { payload, _, _, _ -> payload }.collect {
                VerbaStatusWidgetProvider.refresh(app, it)
            }
        }
        val savedBook = prefs.getString("book-id", "")
        viewModelScope.launch { val core = withContext(Dispatchers.IO) { assets.coreWords }; if (bookWords.value.isEmpty()) bookWords.value = core }
        (assets.books + localDecks.value).find { it.id == savedBook && assets.dictionaryFile(it).isFile }?.let { loadBook(it) }
        viewModelScope.launch(Dispatchers.IO) {
            // Clean orphaned takes after process death without touching a concurrent short recording.
            java.io.File(app.cacheDir, "shadowing").listFiles()?.filter {
                it.name.startsWith("shadow-") && it.extension == "m4a" && System.currentTimeMillis() - it.lastModified() > 180000
            }?.forEach { it.delete() }
            runCatching { assets.refreshManifest() }
        }
        viewModelScope.launch {
            library.resources.collect { rows ->
                val active = track.value ?: return@collect
                cached.value = if (rows.any { it.id == active.filename && it.ready }) assets.audioFile(active).path else null
            }
        }
        viewModelScope.launch {
            archive.collect { payload ->
                val settings = payload.obj("snapshot").obj("vocab_study").obj("settings")
                val syncedMode = settings.obj("theme_mode").str("value")
                if (syncedMode in setOf("system", "light", "dark")) mode.value = syncedMode
                when (settings.obj("reading_scale").str("value")) {
                    "compact" -> scale.value = .9f
                    "normal" -> scale.value = 1f
                    "large" -> scale.value = 1.2f
                }
                val syncedGoal = settings.obj("daily_goal").num("value").toInt()
                if (syncedGoal in 5..200) goal.value = syncedGoal
                val target = settings.obj("exam_target").str("value")
                if (target == exam.value || target.startsWith("kaoyan") && exam.value == "kaoyan") {
                    countdown.value = settings.obj("exam_date").str("value")
                }
            }
        }
    }
    // Room and WorkManager flows must finish cancellation before their databases close.
    internal val lifetime = viewModelScope.coroutineContext.job
    override fun onCleared() {
        hall.close()
        player.close()
        lifetime.invokeOnCompletion { store.close() }
        super.onCleared()
    }

    private fun report(failure: Throwable) { messages.tryEmit(failure.message?.take(130) ?: "操作未完成，请重试。") }
    private fun run(block: suspend CoroutineScope.() -> Unit) = viewModelScope.launch {
        try { block() } catch (error: CancellationException) { throw error } catch (error: Exception) { report(error) }
    }
    fun selectExam(value: String) {
        if (value == exam.value) return
        currentLoad?.cancel()
        opening.value = null
        failedPaper.value = null
        trackLoad?.cancel()
        player.close()
        paper.value = null; track.value = null; nodes.value = emptyList(); cached.value = null
        exam.value = value
        lastPaper.value = previousPaper(value)
        studyPoint.value = StudyPoint.read(prefs.getString("position-$value", null))
        countdown.value = prefs.getString("exam-date-$value", "") ?: ""
        prefs.edit { putString("exam", value) }
        refreshList()
    }
    private fun refreshList() {
        val selected = exam.value
        run {
            val list = withContext(Dispatchers.IO) { repository.list(selected) }
            if (selected == exam.value) papers.value = list
        }
    }
    private var returnTo = Destination.Workbench
    fun closePaper() {
        currentLoad?.cancel()
        trackLoad?.cancel()
        player.close()
        opening.value = null
        failedPaper.value = null
        paper.value = null
        redoUid.value = ""
        page.value = returnTo
        returnTo = Destination.Workbench
    }

    fun open(header: PaperHeader, uid: String = "", redo: Boolean = false, offset: Int? = null, sentence: String = "") {
        currentLoad?.cancel()
        player.close()
        if (page.value != Destination.Workbench) returnTo = page.value
        selectExam(header.exam)
        page.value = Destination.Workbench
        opening.value = header
        failedPaper.value = null
        paper.value = null
        currentLoad = run {
            try {
                val loaded = withContext(Dispatchers.IO) { repository.open(header.key) }
                val exercise = saveLock.withLock { store.exercise(header.key) }
                val target = if (uid.startsWith(header.key + ":freq:")) loaded.sourceUid(sentence).also {
                    if (it.isBlank()) messages.tryEmit("已打开原卷，当前题库未能定位这句摘录。")
                } else uid
                val requested = loaded.parts.find { section ->
                    if (offset != null && uid == "@transcript") section.type == "listening"
                    else if (offset != null) section.passages.any { offset in it.offset until it.offset + it.text.length }
                    else section.items.any { it.uid == target }
                }
                val saved = prefs.getString("part-" + header.key, "")
                val active = requested ?: loaded.parts.find { it.id == saved } ?: loaded.parts.first()
                draftChoices.value = exercise?.choices() ?: archive.value.obj("web_records").rows("attempts")
                    .filter { it.str("paper_key") == header.key }.sortedBy { it.num("submitted_at") }
                    .associate { it.str("uid") to it.str("chosen") }
                graded.value = exercise?.graded().orEmpty()
                focusedUid = ""
                targetQuestion.value = target.takeIf { requested != null }.orEmpty()
                redoUid.value = if (redo) target else ""
                markTarget.value = offset
                part.value = active.id
                paper.value = loaded
                lastPaper.value = header.key
                prefs.edit { putString("paper", header.key).putString("paper-exam", header.exam).putString("paper-" + header.exam, header.key)
                    .putString("part-" + header.key, active.id) }
                if (!redo && loaded.reading == null) rememberStudy(header, active, active.items.find { it.uid == target })
                resolveAudio()
                opening.value = null
                try {
                    withContext(Dispatchers.IO) { repository.cacheFigures(loaded) }
                } catch (error: CancellationException) { throw error }
                catch (_: Exception) { messages.tryEmit("题图尚未下载完成，点图可重试。") }
                imageRevision.value++
                library.refresh()
            } catch (error: CancellationException) { throw error }
            catch (_: Exception) { failedPaper.value = header }
            finally { if (isActive) opening.value = null }
        }
    }

    fun loadStudioImages(key: String) = run {
        withContext(Dispatchers.IO) { repository.cacheFigures(repository.open(key)) }
        imageRevision.value++
        library.refresh()
    }
    fun retryImages() = run {
        val current = paper.value ?: return@run
        withContext(Dispatchers.IO) { repository.cacheFigures(current) }
        imageRevision.value++
        library.refresh()
    }

    fun resumePaper() {
        val key = lastPaper.value
        if (key.isEmpty()) page.value = Destination.Workbench
        else run { withContext(Dispatchers.IO) { repository.header(key) }?.let { open(it) } }
    }

    internal fun rememberStudy(header: PaperHeader, section: Part, question: Question?) {
        val point = StudyPoint(header.key, question?.uid.orEmpty(), question?.number ?: 0,
            section.type == "listening", System.currentTimeMillis())
        if (exam.value == header.exam) studyPoint.value = point
        prefs.edit {
            putString("paper-" + header.exam, header.key)
            putString("position-" + header.exam, point.encode())
        }
    }

    internal fun resumeStudy(target: StudyContinuation?) {
        if (target == null) { page.value = Destination.Workbench; return }
        if (!target.writing) {
            val header = repository.header(target.key)
            if (header != null && header.exam == exam.value) open(header, target.uid)
            else page.value = Destination.Workbench
            return
        }
        val row = archive.value.obj("web_records").rows("compositions").find {
            it.str("uid") == target.uid && it.str("paper_key") == target.key && it.unfinishedDraft()
        }
        if (row == null) { messages.tryEmit("上次草稿已变更，请重新选择。"); return }
        pendingStudioTask.value = buildJsonObject {
            put("resume", true); put("uid", target.uid); put("paper_key", target.key); put("exam", exam.value)
        }.toString()
    }

    internal fun openReading(article: Reading, offset: Int? = null) {
        if (page.value != Destination.Workbench) returnTo = page.value
        currentLoad?.cancel()
        opening.value = null
        failedPaper.value = null
        player.close()
        draftChoices.value = emptyMap()
        graded.value = emptySet()
        redoUid.value = ""
        focusedUid = ""
        part.value = "reading"
        markTarget.value = offset
        paper.value = article.paper()
        page.value = Destination.Workbench
        resolveAudio()
    }

    internal fun importReading(article: Reading? = null, uri: Uri? = null) {
        run {
            val item = withContext(Dispatchers.IO) {
                val item = article ?: kotlin.run {
                    val buffer = ByteArrayOutputStream()
                    (resolver.openInputStream(requireNotNull(uri)) ?: error("无法读取短文。")).use {
                        it.copyBounded(buffer, ReadingLibrary.LIMIT.toLong())
                    }
                    Reading.parse(Crypto.parse(buffer.toByteArray(), ReadingLibrary.LIMIT))
                }
                readings.save(item)
                item
            }
            openReading(item)
        }
    }

    internal fun exportReading(article: Reading, uri: Uri) {
        run {
            withContext(Dispatchers.IO) {
                (resolver.openOutputStream(uri, "wt") ?: error("无法写入短文。")).use {
                    it.write(Crypto.bytes(article.wire(), ReadingLibrary.LIMIT))
                }
            }
            messages.tryEmit("短文 JSON 已保存。")
        }
    }

    fun openWrong(row: JsonObject, redo: Boolean = false, highlight: Boolean = false) = run {
        val key = row.str("paper_key").ifBlank { row.str("uid").substringBefore(':') }
        if (key.startsWith("custom-")) {
            val article = withContext(Dispatchers.IO) { readings.load(key) }
            if (article == null) messages.tryEmit("请先在真题文库导入对应短文。")
            else openReading(article, if (highlight) row.num("start").toInt() else null)
            return@run
        }
        val found = withContext(Dispatchers.IO) { repository.header(key) }
        if (found == null) messages.tryEmit("找不到对应的真题。")
        else open(found, if (row.str("target") == "transcript") "@transcript" else row.str("uid"),
            redo, if (highlight) row.num("start").toInt() else null, row.str("sentence"))
    }

    fun choosePart(id: String) {
        if (part.value == "listening" && id != "listening") player.pause()
        part.value = id
        paper.value?.let { current ->
            prefs.edit { putString("part-" + current.header.key, id) }
            val part = current.parts.find { it.id == id }
            if (part != null && current.reading == null && redoUid.value.isEmpty()) rememberStudy(current.header, part, null)
        }
    }
    private fun resolveAudio() {
        trackLoad?.cancel()
        resolvingTrack.value = false
        track.value = null
        nodes.value = emptyList()
        cached.value = null
        cues.value = emptyList()
        val header = paper.value?.header ?: return
        val path = header.audio ?: return
        resolvingTrack.value = true
        trackLoad = run {
            try {
                val result = withContext(Dispatchers.IO) {
                    val manifest = assets.manifest
                    val found = manifest.find(path) ?: return@withContext null
                    val groups = runCatching {
                        Listening.cues(assets.asset(header.exam + "ListeningCues.json"), header.key, found.duration)
                    }.getOrDefault(emptyList())
                    val file = runCatching { assets.verifiedAudio(found) }.getOrNull()
                    Triple(found, groups, file)
                }
                if (result != null && paper.value?.header?.key == header.key) {
                    cues.value = result.second
                    nodes.value = Sources.audio(result.first, assets.manifest.defaultBase, audioBase.value)
                    cached.value = result.third?.path
                    track.value = result.first
                }
            } finally { if (isActive) resolvingTrack.value = false }
        }
    }

    fun cacheAudio() {
        val selected = track.value ?: return
        run { library.download(setOf(selected.filename)) }
    }

    private fun saveExercise(current: Paper) {
        val answers = draftChoices.value
        val submitted = graded.value
        run { saveLock.withLock { store.saveExercise(current.header.key, answers, submitted) } }
    }

    fun answer(question: Question, choice: String) {
        val current = paper.value ?: return
        val section = current.parts.first { question in it.items }
        if (submitting.value || section.id in graded.value) return
        val selected = draftChoices.value
        if (question.type == "blank" && section.items.any { it.uid != question.uid && selected[it.uid] == choice }) {
            messages.tryEmit("这个词已被使用，请先取消原来的选择。")
            return
        }
        draftChoices.value = if (selected[question.uid] == choice) selected - question.uid
            else selected + (question.uid to choice)
        saveExercise(current)
    }

    fun submit(ids: Set<String>) {
        val current = paper.value ?: return
        if (submitting.value) return
        val answers = draftChoices.value
        submitting.value = true
        run {
            try {
                saveLock.withLock {
                    store.submit(current, ids, answers)
                    if (paper.value === current) graded.value += ids
                }
            } finally { submitting.value = false }
        }
    }

    fun restart(section: Part) {
        if (submitting.value) return
        val current = paper.value ?: return
        draftChoices.value -= section.items.map(Question::uid).toSet()
        graded.value -= section.id
        saveExercise(current)
    }

    fun redo(question: Question, choice: String) {
        val key = paper.value?.header?.key ?: return
        val sectionId = part.value
        run { store.redo(key, question, choice, sectionId) }
    }

    fun bookmark(question: Question, active: Boolean) {
        val key = paper.value?.header?.key ?: return
        run { store.bookmark(key, question, active) }
    }

    fun editMark(row: JsonObject, note: String, color: String, deleted: Boolean) {
        run { store.editMark(row, note, color, deleted) }
    }

    internal fun videoLink(key: String, value: VideoClip?) { run { store.videoLink(key, value) } }

    fun resolveWrong(uid: String, mastered: Boolean = true) { run { store.mastery(uid, mastered) } }
    fun saveStudio(row: JsonObject) { run { store.studio(row) } }
    fun saveDraft(question: Question, text: String, checks: Set<Int>, done: Boolean = false) {
        val header = paper.value?.header ?: return
        pendingDrafts.remove(question.uid)?.cancel()
        pendingDrafts[question.uid] = run { store.draft(header.key, question, text, checks, done) }
    }
    fun annotate(passage: Passage, from: Int, to: Int, color: String, note: String, target: String = "passage") {
        val key = paper.value?.header?.key ?: return
        if (from >= to || to > passage.text.length || to - from > 8000) return
        run { store.highlight(key, passage.offset + from, passage.offset + to, passage.text.substring(from, to), color, note, target) }
    }
    suspend fun lookup(term: String): Word = withContext(Dispatchers.IO) {
        val key = Practice.wordKey(term)
        val personal = archive.value.obj("snapshot").rows("vocabulary").find { Practice.wordKey(it.str("term")) == key }?.word()
        personal?.takeIf { it.meaning.isNotBlank() }
            ?: bookWords.value.find { Practice.wordKey(it.term) == key }
            ?: assets.localDictionary()[key]
            ?: personal ?: Word(term.trim(), "")
    }

    internal fun toggleCause(uid: String, id: String) { run { store.toggleCause(uid, id) } }
    internal fun mistakeNote(uid: String, note: String) { run { store.mistakeNote(uid, note) } }

    fun collect(term: String, sentence: String = "", definition: String = "", tag: String? = null) {
        val clean = term.trim().replace(Regex("\\s+"), " ")
        if (clean.isEmpty() || clean.length > 160 || clean.none { it.isLetter() }) {
            messages.tryEmit("请选择 160 字以内的词或短语。")
            return
        }
        val header = paper.value?.header
        val section = paper.value?.parts?.find { it.id == part.value }
        val source = if (header != null && sentence.isNotBlank()) buildJsonObject {
            val uid = section?.items?.find { it.uid == focusedUid }?.uid ?: section?.items?.firstOrNull()?.uid
            put("paper_key", header.key); put("uid", uid ?: header.key)
            put("title", header.title); put("sentence", sentence.take(800)); put("section", section?.type ?: "reading")
            if (section?.type == "listening") put("audio_pos", player.state.value.position / 1000.0)
        } else null
        run {
            store.collect(if (definition.isBlank()) lookup(clean) else Word(clean, definition), source, tag)
            messages.tryEmit("已收入个人词本。")
        }
    }

    fun loadBook(selection: Book?) {
        libraryLoad?.cancel()
        loadingBook.value = selection
        bookFailure.value = null
        bookProgress.value = -1f
        libraryLoad = run {
            try {
                val words = withContext(Dispatchers.IO) {
                    if (selection != null) assets.dictionary(selection) { ensureActive(); bookProgress.value = it }
                    else assets.coreWords
                }
                bookWords.value = words
                bookTitle.value = selection?.name ?: "核心词表"
                book.value = selection?.id ?: Vocabulary.CORE
                prefs.edit { putString("book-id", book.value) }
                library.refresh()
            } catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) { bookFailure.value = selection; report(error) }
            finally { if (isActive) loadingBook.value = null }
        }
    }

    fun cancelBook() {
        libraryLoad?.cancel()
        loadingBook.value = null
        bookFailure.value = null
    }

    fun startWords(mode: String = "") {
        studyRequest.value = mode.ifBlank { "继续" }
        page.value = Destination.Words
    }

    fun chapter(id: String, value: Int) { run { store.chapter(id, value) } }
    fun editWord(term: String, meaning: String, tags: List<String>) { run { store.updateWord(term, meaning, tags) } }

    fun review(word: Word, known: Boolean, strokes: Int, diff: Difference?, mode: String) {
        if (reviewing.value) return
        val due = mode == "到期" || mode == "错词"
        val id = if (due) Vocabulary.PERSONAL else book.value
        reviewing.value = true
        run {
            try {
                val chunk = if (id == CHUNK_BOOK) chunks.entries.firstOrNull { it.expr == word.term } else null
                val card = if (chunk == null) word else word.copy(meaning = chunk.definition)
                store.review(card, known, id, strokes, diff, due, mode == "错词", chunk?.label)
            }
            finally { reviewing.value = false }
        }
    }

    fun date(value: String) {
        countdown.value = value; prefs.edit { putString("exam-date-${exam.value}", value) }
        run { store.setting("exam_date", JsonPrimitive(value)); store.setting("exam_target", JsonPrimitive(if (exam.value == "kaoyan") "kaoyan1" else exam.value)) }
    }
    fun goal(value: Int) { goal.value = value; prefs.edit { putInt("daily-goal", value) }; run { store.setting("daily_goal", JsonPrimitive(value)) } }
    fun appearance(palette: String = theme.value, scheme: String = mode.value, size: Float = scale.value) {
        theme.value = palette; mode.value = scheme; scale.value = size
        prefs.edit { putString("palette", palette).putString("appearance", scheme).putFloat("reading-scale", size) }
        run {
            store.setting("theme_mode", JsonPrimitive(scheme))
            store.setting("reading_scale", JsonPrimitive(if (size <= .9f) "compact" else if (size >= 1.15f) "large" else "normal"))
        }
    }
    fun audioBase(value: String) {
        if (value.isNotBlank() && runCatching { Sources.https(value.trim()).query == null }.getOrDefault(false).not()) {
            messages.tryEmit("请输入不含凭证和参数的 HTTPS 目录。"); return
        }
        audioBase.value = value.trim(); prefs.edit { putString("audio-base", audioBase.value) }; resolveAudio()
    }
    fun export(uri: Uri, passphrase: String) { run {
        val data = store.wire(store.snapshot())
        withContext(Dispatchers.IO) {
            val encrypted = Crypto.encrypt(data, passphrase)
            (resolver.openOutputStream(uri, "wt") ?: error("无法写入备份。")).use { it.write(Crypto.bytes(encrypted, Crypto.BACKUP_LIMIT)) }
        }
        messages.tryEmit("备份已保存。")
    } }
    private fun backupName(uri: Uri): String {
        val displayName = if (uri.scheme == "content") runCatching {
            resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                val index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (index >= 0 && cursor.moveToFirst()) cursor.getString(index) else null
            }
        }.getOrNull() else uri.lastPathSegment
        return displayName.orEmpty().substringAfterLast('/').substringAfterLast('\\')
            .replace(Regex("[\\p{Cc}\\p{Cf}]"), "").trim().take(200)
    }

    fun import(uri: Uri, passphrase: String) {
        if (loading.value || preview.value != null) return
        loading.value = true
        run {
            try {
                preview.value = withContext(Dispatchers.IO) {
                    val buffer = ByteArrayOutputStream()
                    (resolver.openInputStream(uri) ?: error("无法打开备份。")).use {
                        it.copyBounded(buffer, Crypto.BACKUP_LIMIT.toLong())
                    }
                    val wire = Crypto.parse(buffer.toByteArray())
                    val name = backupName(uri)
                    val key = if (wire.str("format") == Crypto.FORMAT && name.startsWith("verba-before-account-")) {
                        cloud.backupSecret().also { require(it.isNotEmpty()) { "请先用原账号同步一次，再导入这份备份。" } }
                    } else passphrase
                    val data = Crypto.decrypt(wire, key)
                    val format = if (wire.str("format") == Crypto.FORMAT) "加密备份" else "明文备份"
                    val source = if (name.isEmpty()) format else "$format · $name"
                    ArchiveHealth.preview(store.snapshot(), data).copy(source = source)
                }
            } finally { loading.value = false }
        }
    }
    internal fun finishImport(confirmed: Boolean) {
        val pending = preview.value ?: return
        preview.value = null
        if (!confirmed) return
        loading.value = true
        run {
            try {
                store.confirm(pending)
                messages.tryEmit("学习记录已合并。")
            } finally { loading.value = false }
        }
    }
    fun sync(mode: String, target: String, user: String, token: String, passphrase: String) {
        if (loading.value || preview.value != null || cloud.view.value.busy) return
        if (passphrase.isBlank()) { messages.tryEmit("请填写与其他设备相同的同步口令。"); return }
        loading.value = true
        run {
            try {
                val provider = if (mode == "gist") GitHubGist(token, target) else WebDav(target, user, token)
                val remote = withContext(Dispatchers.IO) { provider.pull() }
                if (remote.payload != null) {
                    store.merge(withContext(Dispatchers.Default) {
                        Crypto.decrypt(remote.payload, passphrase, Crypto.CLOUD_LIMIT)
                    })
                }
                val merged = store.wire(store.snapshot())
                val locator = withContext(Dispatchers.IO) {
                    provider.push(Crypto.encrypt(merged, passphrase, Crypto.CLOUD_LIMIT), remote)
                }
                if (mode == "gist" && locator.isNotBlank()) { gist.value = locator; prefs.edit { putString("gist", locator) } }
                lastSyncAt.value = System.currentTimeMillis()
                prefs.edit { putLong("last-sync-at", lastSyncAt.value) }
                messages.tryEmit("加密同步完成。")
            } finally { loading.value = false }
        }
    }
    fun checkUpdate() {
        if (updateState.value is UpdateUiState.Checking || updateState.value is UpdateUiState.Downloading) return
        updateState.value = UpdateUiState.Checking
        updateJob?.cancel()
        updateJob = viewModelScope.launch {
            runCatching { AppUpdater.checkLatest() }
                .onSuccess { found ->
                    updateState.value = if (found != null) UpdateUiState.Available(found)
                    else UpdateUiState.UpToDate(io.github.dkvkvk.verbafolio.BuildConfig.VERSION_NAME)
                }
                .onFailure { err ->
                    updateState.value = UpdateUiState.Error(err.message?.take(120) ?: "检查更新失败，请检查网络连接。")
                }
        }
    }
    fun downloadUpdate(update: AppUpdate) {
        if (updateState.value is UpdateUiState.Downloading) return
        updateState.value = UpdateUiState.Downloading(update, 0f)
        updateJob?.cancel()
        updateJob = viewModelScope.launch {
            runCatching {
                AppUpdater.downloadAndVerify(getApplication<Application>().cacheDir, update) { progress ->
                    updateState.value = UpdateUiState.Downloading(update, progress)
                }
            }.onSuccess { file ->
                updateState.value = UpdateUiState.Ready(update, file)
                messages.tryEmit("安装包已通过 SHA-256 校验，点击「安装更新」即可升级。")
            }.onFailure { err ->
                updateState.value = UpdateUiState.Error(err.message?.take(120) ?: "下载更新失败，请重试。")
            }
        }
    }
    fun refreshPlugins() {
        viewModelScope.launch {
            plugins.refreshCatalog()
                .onSuccess { count -> messages.tryEmit("插件目录已更新，共 $count 款官方扩展。") }
                .onFailure { err -> messages.tryEmit("刷新目录失败：${err.message ?: "请检查网络"}") }
        }
    }
    fun installPlugin(id: String) {
        viewModelScope.launch {
            plugins.install(id)
                .onSuccess { entry -> messages.tryEmit("已安装并启用「${entry.tabTitle}」。") }
                .onFailure { err -> messages.tryEmit("安装失败：${err.message ?: "请重试"}") }
        }
    }
    fun upgradeAllPlugins() {
        viewModelScope.launch {
            plugins.upgradeAll()
                .onSuccess { count -> messages.tryEmit("已完成 $count 款插件升级。") }
                .onFailure { err -> messages.tryEmit("升级失败：${err.message ?: "请重试"}") }
        }
    }
    fun togglePlugin(id: String, enabled: Boolean) {
        plugins.setEnabled(id, enabled)
        if (!enabled && openPluginId.value == id) openPluginId.value = null
        messages.tryEmit(if (enabled) "已启用插件。" else "已停用插件。")
    }
    fun uninstallPlugin(id: String) {
        if (openPluginId.value == id) openPluginId.value = null
        plugins.uninstall(id)
        messages.tryEmit("已卸载插件并清理本地缓存。")
    }
    fun setPluginMirror(url: String) {
        plugins.setMirrorBase(url)
            .onSuccess { saved -> messages.tryEmit(if (saved.isBlank()) "已恢复官方默认插件源。" else "已设置优先插件镜像：$saved") }
            .onFailure { err -> messages.tryEmit(err.message ?: "镜像地址无效。") }
    }
    fun importPluginBundle(rawJson: String) {
        viewModelScope.launch {
            plugins.importBundle(rawJson)
                .onSuccess { entry -> messages.tryEmit("已离线导入并启用「${entry.tabTitle}」。") }
                .onFailure { err -> messages.tryEmit("离线导入失败：${err.message ?: "请检查文件格式"}") }
        }
    }
    fun toggleBuiltinModule(id: String, enabled: Boolean) {
        plugins.setModuleEnabled(id, enabled)
        if (!enabled && id == "review" && page.value == Destination.Review) {
            page.value = Destination.Today
        }
    }
    fun setMinimalMode(minimal: Boolean) {
        plugins.setMinimalMode(minimal)
        if (minimal && page.value == Destination.Review) {
            page.value = Destination.Today
        }
        messages.tryEmit(if (minimal) "已切换精简基础版。" else "已开启全部内置模块。")
    }
    fun handoffToWritingStudio(title: String, prompt: String, starterDraft: String = "", type: String = "writing") {
        val kind = if (type == "translation") "translation" else "writing"
        val taskJson = buildJsonObject {
            put("paper_key", "custom")
            put("uid", "plugin-" + java.util.UUID.randomUUID())
            put("title", title.take(80))
            put("exam", exam.value.ifBlank { "cet6" })
            put("type", kind)
            put("taskType", kind)
            put("prompt", prompt.take(2000))
            put("customPrompt", prompt.take(2000))
            put("initialDraft", starterDraft.take(4000))
        }.toString()
        openPluginId.value = null
        pluginCenterOpen.value = false
        pendingStudioTask.value = taskJson
        messages.tryEmit("已将「${title.take(24)}」发送到写译工坊。")
    }
}
