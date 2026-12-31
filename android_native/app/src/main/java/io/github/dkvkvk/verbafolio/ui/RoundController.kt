package io.github.dkvkvk.verbafolio.ui

import android.app.Application
import android.os.SystemClock
import androidx.compose.runtime.*
import androidx.core.content.edit
import io.github.dkvkvk.verbafolio.data.*
import io.github.dkvkvk.verbafolio.domain.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.*
import java.time.LocalDate

internal enum class RoundStep { Words, WordsDone, Mistakes, MistakesDone, Focus, Summary }

/** The ViewModel owns the queue and cursor so rotating the screen cannot grade a card twice. */
internal class RoundRun(val plan: RoundPlan) {
    val started = SystemClock.elapsedRealtime()
    var step by mutableStateOf(when {
        plan.cards.isNotEmpty() -> RoundStep.Words
        plan.mistakes.isNotEmpty() -> RoundStep.Mistakes
        else -> RoundStep.Focus
    })
    var reviewed by mutableIntStateOf(0)
    var retryIndex by mutableIntStateOf(0)
    var index by mutableIntStateOf(0)
    var busy by mutableStateOf(false)
    var correct by mutableIntStateOf(0)
    var answered by mutableIntStateOf(0)
    var summary by mutableStateOf("")
    val answers = mutableStateMapOf<String, String>()
    val retries = mutableStateMapOf<String, String>()
    var savedDraft = (plan.focus as? RoundFocus.Draft)?.record
    var draft by mutableStateOf(savedDraft?.str("draft").orEmpty())
    val draftLock = Mutex()
    var autosave: Job? = null

    init {
        (plan.focus as? RoundFocus.PracticePart)?.let { main ->
            answers.putAll(main.answers)
            index = main.part.items.indexOfFirst { answers[it.uid].isNullOrBlank() }.coerceAtLeast(0)
        }
    }

    fun moveOn() {
        step = if (step == RoundStep.WordsDone && plan.mistakes.isNotEmpty()) RoundStep.Mistakes else RoundStep.Focus
    }
}

internal class RoundController(private val model: FolioModel, private val store: LearningStore, private val scope: CoroutineScope) {
    val active = MutableStateFlow<RoundRun?>(null)
    val preparing = MutableStateFlow(false)
    val completed = MutableStateFlow(model.prefs.getString("round-day", "").orEmpty() to
        model.prefs.getString("round-summary", "").orEmpty())

    fun start(minutes: Int) {
        if (active.value != null || preparing.value || model.hall.view.value != null) return
        preparing.value = true
        val exam = model.exam.value
        scope.launch {
            try {
                val plan = withContext(Dispatchers.IO) {
                    val archive = store.snapshot()
                    val exercises = store.exercises.first().associateBy { it.paper }
                    val cached = model.repository.cachedKeys()
                    val keys = model.repository.list(exam).map { it.key }.filter { it in cached }
                        .shuffled().sortedBy { key ->
                            when {
                                key == model.lastPaper.value && exercises.containsKey(key) -> 0
                                exercises[key]?.choices()?.isNotEmpty() == true -> 1
                                else -> 2
                            }
                        }
                    SmartRound.plan(archive, minutes, exam, model.chunks.entries, tasks = {
                        Json.parseToJsonElement(model.assets.asset("writing-tasks.json")).jsonArray
                            .map { it.jsonObject }.associateBy { it.str("uid") }
                    }, candidates = keys, answers = exercises.mapValues { it.value.choices() },
                        graded = exercises.mapValues { it.value.graded() }, readings = model.readings::list) { key ->
                        ensureActive()
                        if (key !in cached) null else runCatching {
                            model.repository.open(key, localOnly = true).takeIf(model.repository::hasFigures)
                        }.getOrNull()
                    }
                }
                if (model.page.value == Destination.Today && model.hall.view.value == null) active.value = RoundRun(plan)
            } catch (e: CancellationException) { throw e }
            catch (e: Exception) { model.messages.tryEmit(e.message ?: "暂时无法安排本轮练习。") }
            finally { preparing.value = false }
        }
    }

    private fun save(run: RoundRun, action: suspend () -> Unit) {
        if (active.value !== run || run.busy) return
        run.busy = true
        scope.launch {
            try { action() }
            catch (e: CancellationException) { throw e }
            catch (e: Exception) { model.messages.tryEmit(e.message ?: "未能保存，请重试。") }
            finally { run.busy = false }
        }
    }

    fun rate(run: RoundRun, known: Boolean) = save(run) {
        val card = run.plan.cards[run.reviewed]
        store.review(card.word, known, if (card.chunk == null) Vocabulary.PERSONAL else CHUNK_BOOK,
            0, null, card.chunk == null, tag = card.chunk?.label)
        run.reviewed++
        if (run.reviewed == run.plan.cards.size) run.step = RoundStep.WordsDone
    }

    fun retry(run: RoundRun, choice: String) = save(run) {
        val item = run.plan.mistakes[run.retryIndex]
        store.drill(listOf(item), mapOf(item.question.uid to choice))
        if (choice == item.question.answer) run.correct++
        run.answered++
        run.retries[item.question.uid] = choice
        run.retryIndex++
        if (run.retryIndex == run.plan.mistakes.size) run.step = RoundStep.MistakesDone
    }

    fun choose(run: RoundRun, question: Question, option: String) = save(run) {
        val focus = run.plan.focus as RoundFocus.PracticePart
        val choices = run.answers.toMap() + (question.uid to option)
        val key = focus.paper.header.key
        store.saveExercise(key, choices, store.exercise(key)?.graded().orEmpty())
        run.answers[question.uid] = option
        model.lastPaper.value = key
        model.rememberStudy(focus.paper.header, focus.part, question)
        model.prefs.edit { putString("paper", key); putString("part-$key", focus.part.id) }
    }

    private suspend fun persistDraft(run: RoundRun, done: Boolean) = run.draftLock.withLock {
        val prior = run.savedDraft ?: return@withLock
        val text = run.draft
        if (!done && prior.str("draft") == text) return@withLock
        val now = maxOf(System.currentTimeMillis() / 1000.0, prior.num("updated_at") + .001)
        val updated = buildJsonObject {
            prior.forEach(::put)
            put("draft", text)
            if (text != prior.str("draft")) put("ai_feedback", "")
            put("updated_at", now)
            if (done) put("completed_at", now)
        }
        store.studio(updated)
        run.savedDraft = updated
    }

    fun editDraft(run: RoundRun, value: String) {
        run.draft = value
        run.autosave?.cancel()
        run.autosave = scope.launch {
            delay(300)
            try { persistDraft(run, false) }
            catch (e: CancellationException) { throw e }
            catch (e: Exception) { model.messages.tryEmit("草稿暂未保存，请重试。") }
        }
    }

    fun finish(run: RoundRun) = save(run) {
        if (run.step != RoundStep.Focus) return@save
        when (val focus = run.plan.focus) {
            is RoundFocus.PracticePart -> {
                if (focus.part.items.any { run.answers[it.uid].isNullOrEmpty() }) return@save
                val choices = run.answers.toMap()
                store.submit(focus.paper, setOf(focus.part.id), choices)
                val grade = Practice.grade(focus.part.items, choices)
                run.correct += grade.correct
                run.answered += grade.total
            }
            is RoundFocus.Draft -> {
                if (run.draft.isBlank()) return@save
                run.autosave?.cancelAndJoin()
                persistDraft(run, true)
            }
            is RoundFocus.ReadingText -> Unit
        }
        val day = LocalDate.now().toString()
        val elapsed = (SystemClock.elapsedRealtime() - run.started) / 1000
        val accuracy = if (run.answered == 0) "—" else "${Practice.Grade(run.correct, run.answered).percentage}%（${run.correct}/${run.answered}）"
        run.summary = "用时 %02d:%02d · 温故 %d 词".format(elapsed / 60, elapsed % 60, run.reviewed) + " · 客观题正确率 $accuracy"
        model.prefs.edit { putString("round-day", day); putString("round-summary", run.summary) }
        completed.value = day to run.summary
        run.step = RoundStep.Summary
        withContext(Dispatchers.IO) { VerbaStatusWidgetProvider.refresh(model.getApplication<Application>(), store.snapshot()) }
    }

    fun leave(run: RoundRun) = save(run) {
        if (run.step == RoundStep.Focus && run.plan.focus is RoundFocus.Draft) {
            run.autosave?.cancelAndJoin()
            persistDraft(run, false)
        }
        active.value = null
    }
}
