package io.github.dkvkvk.verbafolio.ui

import android.media.MediaPlayer
import androidx.core.content.edit
import io.github.dkvkvk.verbafolio.data.LearningStore
import io.github.dkvkvk.verbafolio.domain.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.*
import java.io.File

internal data class SessionView(val paper: Paper?, val checkpoint: ExamCheckpoint? = null,
    val report: JsonObject? = null, val track: File? = null, val message: String = "")

/** Owned by the ViewModel. Deliberately independent of the seekable Media3 study session. */
internal class ExamController(private val model: FolioModel, private val store: LearningStore, private val scope: CoroutineScope) {
    private val key = "full-exam"
    val view = MutableStateFlow<SessionView?>(null)
    private var job: Job? = null
    private var audio: MediaPlayer? = null

    fun restore() {
        val raw = model.prefs.getString(key,null) ?: return
        val checkpoint = runCatching { Json.decodeFromString<ExamCheckpoint>(raw) }.getOrNull() ?: return
        open(checkpoint.key, checkpoint.copy(resumed = true))
    }

    fun open(paperKey: String, saved: ExamCheckpoint? = null, result: JsonObject? = null) {
        if (job?.isActive == true || view.value != null) return
        model.player.close()
        // Keep the original checkpoint in control while its local assets are being recovered.
        if (saved != null) view.value = SessionView(null, saved)
        job = scope.launch {
            try {
                val paper = withContext(Dispatchers.IO) {
                    if (result != null) runCatching { model.repository.open(paperKey, localOnly = true) }.getOrNull()
                    else model.repository.open(paperKey, localOnly = true)
                }
                if (result != null) {
                    view.value = SessionView(paper, report = result)
                    return@launch
                }
                check(paper != null && paper.examReady()) { "本卷题型不完整，请换一套完整卷。" }
                val file = withContext(Dispatchers.IO) {
                    check(model.repository.hasFigures(paper)) { "题图尚未缓存完整，请在离线管理下载本卷。" }
                    model.assets.manifest.find(paper.header.audio)?.let { model.assets.verifiedAudio(it) }
                }
                val needsAudio = paper.header.exam != "kaoyan" && (saved == null ||
                    !saved.played && saved.advance(System.currentTimeMillis()).phase <= 1)
                check(!needsAudio || file != null) { "请先在离线管理缓存本套听力。" }
                begin(paper, saved ?: ExamCheckpoint(paperKey, paper.header.exam), file)
            } catch (error: CancellationException) { throw error }
            catch (error: Exception) {
                val message = error.message ?: "请先打开本套试卷并缓存听力。"
                if (saved != null) view.value = SessionView(null, saved, message = message)
                else model.messages.tryEmit(message)
            }
        }
    }

    fun retryRestore() {
        val current = view.value ?: return
        val state = current.checkpoint ?: return
        if (current.paper != null || current.message.isBlank() || job?.isActive == true) return
        view.value = null
        open(state.key, state)
    }

    internal fun begin(paper: Paper, state: ExamCheckpoint, track: File?) {
        view.value = SessionView(paper, state, track = track)
        persist(state)
        job = scope.launch {
            while (isActive && view.value?.checkpoint != null) {
                advance()
                delay(300)
            }
        }
    }

    private fun persist(state: ExamCheckpoint) {
        model.prefs.edit { putString(key, Json.encodeToString(state)) }
    }

    fun answer(question: Question, text: String) {
        val current = view.value ?: return
        val state = current.checkpoint ?: return
        if (!state.allows(question.section) || state.remaining(System.currentTimeMillis()) <= 0) return
        val updated = if (question.options.isEmpty()) state.copy(drafts = state.drafts + (question.uid to text.take(30000)))
            else state.copy(answers = state.answers + (question.uid to text))
        view.value = current.copy(checkpoint = updated)
        persist(updated)
    }

    fun play() {
        val current = view.value ?: return
        val file = current.track ?: return
        val next = current.checkpoint?.consume(System.currentTimeMillis()) ?: return
        persist(next)
        view.value = current.copy(checkpoint = next)
        try {
            val player = MediaPlayer()
            audio = player
            player.setOnPreparedListener { if (it === audio) it.start() }
            player.setOnCompletionListener { stop() }
            player.setOnErrorListener { _, _, _ ->
                model.messages.tryEmit("听力文件无法播放。")
                stop()
                true
            }
            player.setDataSource(file.path)
            player.prepareAsync()
        } catch (_: Exception) {
            stop()
            model.messages.tryEmit("无法打开听力文件。")
        }
    }

    private fun stop() {
        audio?.release()
        audio = null
    }

    private var submitting = false
    fun advance(phase: Int? = null, retry: Boolean = false) {
        val current = view.value ?: return
        val state = current.checkpoint ?: return
        if (submitting || !retry && current.message.isNotBlank()) return
        val now = System.currentTimeMillis()
        val next = state.advance(now, phase == state.phase)
        if (state === next && !next.done) return
        stop()
        persist(next)
        view.value = current.copy(checkpoint = next, message = "")
        if (!next.done) return
        submitting = true
        scope.launch {
            try {
                val paper = checkNotNull(current.paper)
                val result = next.result(paper, now / 1000.0)
                val saved = store.submitExam(paper, result)
                model.prefs.edit { remove(key) }
                view.value = SessionView(paper, report = saved.obj("web_records").rows("examSims").first { it.str("id") == next.id })
            } catch (error: CancellationException) { throw error }
            catch (_: Exception) { view.value = current.copy(checkpoint = next, message = "保存未完成，断点已保留。") }
            finally { submitting = false }
        }
    }

    fun assess(writing: List<Int>, translation: List<Int>) {
        val current = view.value ?: return
        val old = current.report ?: return
        val rated = buildJsonObject {
            old.forEach(::put)
            put("writing", JsonArray(writing.map(::JsonPrimitive)))
            put("translation", JsonArray(translation.map(::JsonPrimitive)))
            put("updated_at", maxOf(old.num("updated_at") + .001, System.currentTimeMillis() / 1000.0))
        }
        val result = JsonObject(rated + ("total" to JsonPrimitive(checkNotNull(estimatedTotal(rated)))))
        scope.launch {
            try {
                store.assessExam(result)
                if (view.value === current) view.value = current.copy(report = result)
            } catch (error: CancellationException) { throw error }
            catch (_: Exception) { model.messages.tryEmit("保存失败，请重试。") }
        }
    }

    fun leave() {
        if (submitting) return
        job?.cancel()
        model.prefs.edit { remove(key) }
        view.value = null
        stop()
    }

    fun close() {
        job?.cancel()
        stop()
    }
}
