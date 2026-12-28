package io.github.dkvkvk.verbafolio.data

import androidx.core.content.edit

import android.content.Context
import androidx.room.*
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase
import io.github.dkvkvk.verbafolio.BuildConfig
import io.github.dkvkvk.verbafolio.domain.*
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.Dispatchers
import kotlinx.serialization.json.*
import java.time.LocalDate
import java.util.UUID

@Entity(tableName = "learning_snapshot")
data class SnapshotRow(@PrimaryKey val id: Int = 1, val payload: String)

@Entity(tableName = "exercise")
data class ExerciseRow(@PrimaryKey val paper: String, val answers: String, val submitted: String) {
    fun choices() = Json.decodeFromString<Map<String, String>>(answers)
    fun graded() = Json.decodeFromString<Set<String>>(submitted)
}

@Dao
interface SnapshotDao {
    @Query("SELECT * FROM learning_snapshot WHERE id=1") fun observe(): Flow<SnapshotRow?>
    @Query("SELECT * FROM learning_snapshot WHERE id=1") suspend fun read(): SnapshotRow?
    @Insert(onConflict = OnConflictStrategy.REPLACE) suspend fun write(row: SnapshotRow)
    @Query("SELECT * FROM exercise") fun exercises(): Flow<List<ExerciseRow>>
    @Query("SELECT * FROM exercise WHERE paper=:paper") suspend fun exercise(paper: String): ExerciseRow?
    @Insert(onConflict = OnConflictStrategy.REPLACE) suspend fun save(row: ExerciseRow)
}

@Database(entities = [SnapshotRow::class, ExerciseRow::class], version = 2, exportSchema = false)
abstract class LearningDatabase : RoomDatabase() { abstract fun snapshots(): SnapshotDao }

class LearningStore(context: Context) : java.io.Closeable {
    // A worker opens a separate Room instance. Invalidate observers as soon as the
    // transaction commits, even if the subsequent upload fails or gets cancelled.
    private companion object { val cloudCommits = MutableStateFlow(0L) }
    private val database = Room.databaseBuilder(context, LearningDatabase::class.java, "folio-learning.db")
        .setJournalMode(RoomDatabase.JournalMode.TRUNCATE)
        .addCallback(object : RoomDatabase.Callback() {
            override fun onOpen(db: SupportSQLiteDatabase) {
                db.query("PRAGMA busy_timeout = 5000").close()
            }
        })
        .addMigrations(object : Migration(1, 2) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("CREATE TABLE IF NOT EXISTS exercise (paper TEXT NOT NULL PRIMARY KEY, answers TEXT NOT NULL, submitted TEXT NOT NULL)")
            }
        }).build()
    override fun close() = database.close()
    private val dao = database.snapshots()
    val prefs = context.getSharedPreferences("folio", Context.MODE_PRIVATE)
    private val device = prefs.getString("replica", null) ?: ("a-" + UUID.randomUUID().toString().replace("-", "").take(22))
        .also { prefs.edit { putString("replica", it) } }
    val exercises = dao.exercises()
    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    val data = cloudCommits.flatMapLatest { dao.observe() }.map(::decode).flowOn(Dispatchers.Default)
    private fun decode(row: SnapshotRow?) = row?.let { Json.parseToJsonElement(it.payload).jsonObject } ?: SyncMerge.empty
    suspend fun snapshot() = decode(dao.read())
    private suspend fun mutate(change: (JsonObject) -> JsonObject) = database.withTransaction {
        val updated = change(decode(dao.read()))
        dao.write(SnapshotRow(payload = updated.toString()))
        updated
    }
    suspend fun merge(other: JsonObject) = mutate { SyncMerge.merge(it, other) }
    internal suspend fun confirm(preview: ImportPreview) = mutate { current ->
        // Keep the comparison and the write in a single Room transaction.
        check(current == preview.before) { "预览后本机档案已变化，请重新选择文件。" }
        preview.merged
    }
    internal suspend fun commitCloud(before: JsonObject, next: JsonObject, active: () -> Boolean): Boolean =
        database.withTransaction {
            if (!active() || decode(dao.read()) != before) return@withTransaction false
            if (before != next) dao.write(SnapshotRow(payload = next.toString()))
            check(active()) { "同步任务已取消。" }
            true
        }.also { committed -> if (committed && before != next) cloudCommits.update { it + 1 } }
    fun wire(payload: JsonObject) = JsonObject(payload + mapOf(
        "lan_format" to JsonPrimitive(SyncMerge.SNAPSHOT), "client" to JsonPrimitive("android"),
        "version" to JsonPrimitive(BuildConfig.VERSION_NAME), "user" to JsonPrimitive(""), "updated_at" to JsonPrimitive(System.currentTimeMillis() / 1000)))

    suspend fun exercise(key: String) = dao.exercise(key)
    suspend fun saveExercise(key: String, choices: Map<String, String>, graded: Set<String>) =
        dao.save(ExerciseRow(key, Json.encodeToString(choices), Json.encodeToString(graded)))

    suspend fun submit(paper: Paper, ids: Set<String>, choices: Map<String, String>) = database.withTransaction {
        val prior = dao.exercise(paper.header.key)?.graded().orEmpty()
        val newlyGraded = ids - prior
        if (newlyGraded.isEmpty()) return@withTransaction
        val questions = paper.parts.filter { it.id in newlyGraded }.flatMap(Part::items)
        val time = stamp()
        val attempts = questions.filter { it.options.isNotEmpty() && !it.answer.isNullOrEmpty() }.map { question ->
            val choice = choices[question.uid].orEmpty()
            buildJsonObject {
                put("uid", question.uid); put("paper_key", paper.header.key); put("q_no", question.number); put("stem", question.stem.take(200))
                put("section_id", paper.parts.first { question in it.items }.id)
                put("chosen", choice); put("answer", question.answer)
                put("is_correct", if (choice == question.answer) 1 else 0)
                put("submitted_at", time); put("round_finished", true)
            }
        }
        val mistakes = attempts.filter { it.str("chosen").isNotEmpty() && it.str("chosen") != it.str("answer") }
            .map { it.str("uid") }.toSet()
        mutate { payload ->
            val records = payload.obj("web_records")
            val mastery = records.rows("mastery").filterNot { it.str("uid") in mistakes } +
                mistakes.map { uid -> buildJsonObject { put("uid", uid); put("resolved", false); put("updated_at", time) } }
            val next = JsonObject(records + mapOf(
                "attempts" to JsonArray(records.rows("attempts") + attempts), "mastery" to JsonArray(mastery)))
            JsonObject(payload + ("web_records" to next))
        }
        saveExercise(paper.header.key, choices, prior + newlyGraded)
    }

    internal suspend fun submitExam(paper: Paper, result: JsonObject) = mutate { payload ->
        val records = payload.obj("web_records")
        if (records.rows("examSims").any { it["id"] == result["id"] }) return@mutate payload
        val now = result.num("submitted_at")
        val attempts = records.rows("attempts").toMutableList()
        val mastery = records.rows("mastery").associateBy { it.str("uid") }.toMutableMap()
        for (part in paper.parts) for (q in part.items) {
            if (q.options.isEmpty()) continue
            val chosen = result.obj("answers").str(q.uid)
            val right = chosen == q.answer
            attempts += buildJsonObject {
                put("uid", q.uid); put("paper_key", paper.header.key); put("q_no", q.number)
                put("section_id", part.id); put("chosen", chosen); put("answer", q.answer)
                put("is_correct", if (right) 1 else 0); put("stem", q.stem.take(200))
                put("submitted_at", now); put("round_finished", true); put("sim_id", result.str("id"))
            }
            if (!right) mastery[q.uid] = buildJsonObject {
                put("uid", q.uid); put("resolved", false)
                put("updated_at", maxOf(now, (mastery[q.uid]?.num("updated_at") ?: 0.0) + .001))
            }
        }
        val next = JsonObject(records + mapOf("attempts" to JsonArray(attempts),
            "mastery" to JsonArray(mastery.values.toList()), "examSims" to JsonArray(records.rows("examSims") + result)))
        JsonObject(payload + ("web_records" to next))
    }

    internal suspend fun assessExam(row: JsonObject) = append("examSims", row, "id")

    internal suspend fun collectTerms(entries: List<ExamTerm>) = mutate { payload ->
        val snapshot = payload.obj("snapshot")
        val cards = snapshot.rows("vocabulary").associateBy { Practice.wordKey(it.str("term")) }.toMutableMap()
        val known = knownWords(cards.values.toList(), snapshot.obj("vocab_study"))
        val now = stamp()
        for (entry in entries) {
            val old = cards[entry.term] ?: buildJsonObject {
                put("term", entry.term); put("stage", 0); put("added_at", now); put("due", 0); put("reviewed_at", 0)
            }
            val context = buildJsonObject {
                put("uid", entry.paper_key + ":freq:" + entry.term); put("paper_key", entry.paper_key)
                put("title", entry.year + " · 真题高频词"); put("sentence", entry.example)
            }
            cards[entry.term] = buildJsonObject {
                old.forEach(::put)
                put("meaning", old.str("meaning").ifBlank { entry.meaning })
                put("usphone", old.str("usphone").ifBlank { entry.usphone })
                put("ukphone", old.str("ukphone").ifBlank { entry.ukphone })
                val tag = JsonPrimitive(if (entry.term in known) "真题高频" else "高频未掌握")
                put("tags", JsonArray((old.items("tags") + tag).distinct().take(12)))
                put("contexts", JsonArray((listOf(context) + old.rows("contexts")).distinct().take(12)))
                put("updated_at", maxOf(now, old.num("updated_at") + .001))
            }
        }
        withSnapshot(payload, JsonObject(snapshot + ("vocabulary" to JsonArray(cards.values.toList()))))
    }

    internal suspend fun drill(rows: List<DrillItem>, answers: Map<String, String>) = mutate { payload ->
        val records = payload.obj("web_records")
        val mastery = records.rows("mastery").associateBy { it.str("uid") }.toMutableMap()
        val attempts = records.rows("attempts").toMutableList()
        val native = payload.obj("snapshot").obj("study").rows("wrong_book").associateBy { it.str("uid") }
        val now = stamp()
        for (item in rows) {
            val q = item.question
            val chosen = answers[q.uid] ?: continue
            val right = chosen == q.answer
            val previous = native[q.uid]?.let { localTime(it.str("updated_at").ifBlank { it.str("last_wrong_at") }) } ?: 0L
            val time = maxOf(now, (mastery[q.uid]?.num("updated_at") ?: 0.0) + .001, previous / 1000.0 + .001)
            attempts += buildJsonObject {
                put("uid", q.uid); put("paper_key", item.source.key); put("q_no", q.number)
                put("section_id", item.sectionId)
                put("chosen", chosen); put("answer", q.answer); put("stem", q.stem.take(200))
                put("is_correct", if (right) 1 else 0); put("submitted_at", now); put("round_finished", true)
            }
            mastery[q.uid] = buildJsonObject { put("uid", q.uid); put("resolved", right); put("updated_at", time) }
        }
        JsonObject(payload + ("web_records" to JsonObject(records + mapOf(
            "attempts" to JsonArray(attempts), "mastery" to JsonArray(mastery.values.toList())))))
    }

    suspend fun redo(paper: String, question: Question, choice: String, sectionId: String = question.section) = database.withTransaction {
        append("attempts", buildJsonObject {
            put("uid", question.uid); put("paper_key", paper); put("q_no", question.number); put("stem", question.stem.take(200))
            put("section_id", sectionId)
            put("chosen", choice); put("answer", question.answer)
            put("is_correct", if (choice == question.answer) 1 else 0)
            put("submitted_at", stamp()); put("round_finished", true)
        })
        mastery(question.uid, choice == question.answer)
    }

    suspend fun bookmark(key: String, question: Question, active: Boolean) = mutate { payload ->
        val records = payload.obj("web_records")
        val kept = records.rows("bookmarks").filterNot { it.str("uid") == question.uid }
        val rows = if (!active) kept else kept + buildJsonObject {
            put("uid", question.uid); put("paper_key", key); put("q_no", question.number); put("stem", question.stem.take(200))
            put("section", question.section); put("updated_at", stamp())
        }
        JsonObject(payload + ("web_records" to JsonObject(records + ("bookmarks" to JsonArray(rows)))))
    }

    suspend fun editMark(row: JsonObject, note: String, color: String, deleted: Boolean) =
        append("highlights", JsonObject(row + mapOf("note" to JsonPrimitive(note.take(4000)), "color" to JsonPrimitive(color),
            "deleted" to JsonPrimitive(deleted), "updated_at" to JsonPrimitive(stamp()))), "id")

    internal suspend fun mistakeTag(uid: String, ids: Collection<String>, note: String) =
        updateTag(uid) { ids to note }

    // Read-modify-write inside the Room transaction; rapid taps must not lose earlier selections.
    internal suspend fun toggleCause(uid: String, id: String) = updateTag(uid) { prior ->
        val ids = prior?.tags.orEmpty()
        val updated = when {
            id in ids -> ids - id
            ids.size < 3 -> ids + id
            else -> ids
        }
        updated to prior?.note.orEmpty()
    }

    internal suspend fun mistakeNote(uid: String, note: String) =
        updateTag(uid) { it?.tags.orEmpty() to note }

    private suspend fun updateTag(uid: String, edit: (MistakeTag?) -> Pair<Collection<String>, String>) = mutate { payload ->
        val records = payload.obj("web_records")
        val rows = records.obj("mistakeTags")
        val previous = MistakeTags.read(rows, uid)
        val (ids, note) = edit(previous)
        val time = maxOf(System.currentTimeMillis(), (previous?.time ?: 0L) + 1)
        val next = MistakeTags.make(uid, ids, note, time)
        require(MistakeTags.read(JsonObject(mapOf(uid to next.wire())), uid) != null) { "错因或备注格式无效。" }
        val updated = JsonObject(rows + (uid to next.wire()))
        JsonObject(payload + ("web_records" to JsonObject(records + ("mistakeTags" to updated))))
    }

    internal suspend fun videoLink(key: String, value: VideoClip?) = mutate { payload ->
        val records = payload.obj("web_records")
        val links = VideoGuides.edit(records.rows("videoLinks"), key, value, stamp())
        JsonObject(payload + ("web_records" to JsonObject(records + ("videoLinks" to links))))
    }

    suspend fun mastery(uid: String, resolved: Boolean) = append("mastery", buildJsonObject {
        put("uid", uid); put("resolved", resolved); put("updated_at", stamp())
    }, "uid")
    suspend fun studio(row: JsonObject) = mutate { payload ->
        withRecord(payload, "compositions", row, "uid")
    }
    suspend fun draft(paper: String, question: Question, text: String, rubric: Set<Int>, completed: Boolean) = mutate { payload ->
        val previous = payload.obj("web_records").rows("compositions").firstOrNull { it.str("uid") == question.uid && it.str("paper_key") == paper }
        val row = buildJsonObject {
            previous?.forEach { (key, value) -> put(key, value) }
            put("uid", question.uid); put("paper_key", paper); put("type", question.section)
            put("draft", text); put("ai_feedback", ""); put("updated_at", stamp())
            put("rubric_checks", JsonArray(rubric.sorted().map(::JsonPrimitive)))
            if (completed) put("completed_at", stamp()) else previous?.get("completed_at")?.let { put("completed_at", it) }
        }
        withRecord(payload, "compositions", row, "uid")
    }
    suspend fun highlight(paper: String, start: Int, end: Int, quote: String, color: String, note: String, target: String = "passage") =
        append("highlights", buildJsonObject {
            require(end > start && quote.length == end - start && quote.length <= 8000)
            put("id", UUID.randomUUID().toString()); put("paper_key", paper); put("target", target)
            put("start", start); put("end", end); put("text", quote); put("color", color); put("note", note.take(4000))
            put("deleted", false); put("updated_at", stamp())
        })
    suspend fun collect(word: Word, source: JsonObject? = null, tag: String? = null) = mutate { payload ->
        val snapshot = payload.obj("snapshot")
        val rows = snapshot.rows("vocabulary")
        val existing = rows.firstOrNull { Practice.wordKey(it.str("term")) == Practice.wordKey(word.term) }
        val base = existing ?: JsonObject(mapOf("stage" to JsonPrimitive(0), "due" to JsonPrimitive(0), "reviewed_at" to JsonPrimitive(0)))
        val next = buildJsonObject {
            base.forEach(::put)
            if (existing == null) put("added_at", stamp())
            put("term", word.term); put("meaning", word.meaning.ifBlank { base.str("meaning") })
            if (word.us.isNotBlank()) put("usphone", word.us)
            if (word.uk.isNotBlank()) put("ukphone", word.uk)
            put("updated_at", maxOf(stamp(), base.num("updated_at") + .001))
            put("tags", JsonArray((listOfNotNull(tag?.let(::JsonPrimitive)) + base.items("tags")).distinct().take(12)))
            if (source != null) put("contexts", JsonArray((listOf(source) + base.rows("contexts")).distinct().take(12)))
        }
        withSnapshot(payload, JsonObject(snapshot + ("vocabulary" to JsonArray(rows.filter { it !== existing } + next))))
    }
    suspend fun review(word: Word, known: Boolean, book: String, keystrokes: Int, diff: Difference?, dueReview: Boolean,
                       drill: Boolean = false, tag: String? = null) = mutate { payload ->
        val snapshot = payload.obj("snapshot")
        val rows = snapshot.rows("vocabulary")
        val existing = rows.firstOrNull { Practice.wordKey(it.str("term")) == Practice.wordKey(word.term) }
        val now = System.currentTimeMillis() / 1000
        val schedule = Practice.schedule(existing?.num("stage")?.toInt() ?: 0, known, now)
        val card = buildJsonObject {
            existing?.forEach(::put)
            put("term", word.term); put("meaning", word.meaning.ifBlank { existing?.str("meaning").orEmpty() })
            if (word.us.isNotBlank()) put("usphone", word.us)
            if (word.uk.isNotBlank()) put("ukphone", word.uk)
            if (existing == null) put("added_at", now)
            if (schedule.stage >= 3 && (existing?.num("stage") ?: 0.0) < 3) put("mastered_at", now)
            put("stage", schedule.stage); put("due", schedule.due); put("reviewed_at", now); put("updated_at", stamp())
            val tags = existing?.items("tags").orEmpty()
            put("tags", JsonArray(if (tag == null) tags else (listOf(JsonPrimitive(tag)) + tags).distinct().take(12)))
        }
        val study = snapshot.obj("vocab_study")
        val day = LocalDate.now().toString()
        val daily = study.obj("daily_stats")
        val replicas = daily.obj(day)
        val ours = replicas.obj(device)
        val counter = buildJsonObject {
            ours.forEach(::put)
            val field = if (dueReview) "reviews" else "words"
            put(field, ours.num(field).toInt() + 1)
            put("keystrokes", ours.num("keystrokes").toInt() + keystrokes)
            put("errors", ours.num("errors").toInt() + (diff?.errors ?: 0).coerceAtMost(keystrokes))
            diff?.edits?.filterNot(Edit::matches)?.groupBy { it.expected.uppercase() }?.forEach { (letter, rows) ->
                if (letter.length == 1 && letter[0] in 'A'..'Z') {
                    val name = "missed_$letter"
                    put(name, ours.num(name).toInt() + rows.size)
                }
            }
        }
        val updated = JsonObject(study + ("daily_stats" to JsonObject(
            (daily + (day to JsonObject(replicas + (device to counter)))).toSortedMap().entries.toList().takeLast(366).associate { it.toPair() }
        )))
        val recorded = Vocabulary.record(updated, word.term, known, book, device, diff?.edits.orEmpty(), System.currentTimeMillis())
        val changed = if (drill && known) Vocabulary.mark(recorded, word.term, true, System.currentTimeMillis()) else recorded
        withSnapshot(payload, JsonObject(snapshot + mapOf("vocabulary" to JsonArray(rows.filter { it !== existing } + card), "vocab_study" to changed)))
    }

    suspend fun chapter(id: String, value: Int) = mutate { payload ->
        val snapshot = payload.obj("snapshot")
        val study = Vocabulary.chapter(snapshot.obj("vocab_study"), id, value, System.currentTimeMillis())
        withSnapshot(payload, JsonObject(snapshot + ("vocab_study" to study)))
    }

    suspend fun updateWord(term: String, meaning: String, tags: List<String>) = mutate { payload ->
        val snapshot = payload.obj("snapshot")
        val cards = snapshot.rows("vocabulary").map { row ->
            if (Practice.wordKey(row.str("term")) != Practice.wordKey(term)) row
            else JsonObject(row + mapOf("meaning" to JsonPrimitive(meaning.trim().take(3000)),
                "tags" to JsonArray(tags.map { it.trim().take(24) }.filter(String::isNotBlank).distinct().take(12).map(::JsonPrimitive)),
                "updated_at" to JsonPrimitive(stamp())))
        }
        withSnapshot(payload, JsonObject(snapshot + ("vocabulary" to JsonArray(cards))))
    }

    suspend fun setting(key: String, value: JsonElement) = mutate { payload ->
        val snapshot = payload.obj("snapshot"); val study = snapshot.obj("vocab_study")
        val previous = study.obj("settings").obj(key)
        val settings = JsonObject(study.obj("settings") + (key to buildJsonObject {
            put("value", value); put("at", maxOf(System.currentTimeMillis(), previous.num("at").toLong() + 1))
        }))
        withSnapshot(payload, JsonObject(snapshot + ("vocab_study" to JsonObject(study + ("settings" to settings)))))
    }
    private suspend fun append(field: String, row: JsonObject, replace: String? = null) = mutate { withRecord(it, field, row, replace) }
    private fun withRecord(payload: JsonObject, field: String, row: JsonObject, replace: String?): JsonObject {
        val records = payload.obj("web_records")
        val rows = records.rows(field).filter { replace == null || it[replace] != row[replace] ||
            (field == "compositions" && it["paper_key"] != row["paper_key"]) }
        return JsonObject(payload + ("web_records" to JsonObject(records + (field to JsonArray(rows + row)))))
    }
    private fun withSnapshot(payload: JsonObject, snapshot: JsonObject) = JsonObject(payload + ("snapshot" to snapshot))
    private fun stamp() = System.currentTimeMillis() / 1000.0
}
