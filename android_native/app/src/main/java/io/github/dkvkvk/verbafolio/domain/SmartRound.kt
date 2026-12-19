package io.github.dkvkvk.verbafolio.domain

import kotlinx.serialization.json.JsonObject
import kotlin.random.Random

internal data class RoundCard(val word: Word, val chunk: Chunk? = null)
internal sealed interface RoundFocus {
    data class Draft(val record: JsonObject, val prompt: String) : RoundFocus
    data class PracticePart(val paper: Paper, val part: Part, val answers: Map<String, String>) : RoundFocus
    data class ReadingText(val title: String, val body: String) : RoundFocus
}

internal data class RoundPlan(val minutes: Int, val cards: List<RoundCard>, val mistakes: List<DrillItem>,
    val cause: String, val focus: RoundFocus)

internal object SmartRound {
    fun cards(snapshot: JsonObject, minutes: Int, now: Long, chunks: List<Chunk>, exam: String,
              random: Random = Random.Default): List<RoundCard> {
        require(minutes in setOf(10, 15, 20))
        val limit = minutes - 5
        val due = Vocabulary.queue(snapshot, now).distinctBy { Practice.wordKey(it.term) }.take(limit)
        if (due.isNotEmpty()) return due.map { RoundCard(it) }
        val existing = snapshot.rows("vocabulary").mapTo(hashSetOf()) { Practice.wordKey(it.str("term")) }
        val extra = chunks.filter { it.kind == "polysemy" && exam in it.exams && Practice.wordKey(it.expr) !in existing }
            .distinctBy { Practice.wordKey(it.expr) }.shuffled(random).take(limit)
        return extra.map { RoundCard(Word(it.expr, it.definition), it) }
    }

    fun plan(archive: JsonObject, minutes: Int, exam: String, chunks: List<Chunk>,
             tasks: () -> Map<String, JsonObject>, candidates: List<String>,
             answers: Map<String, Map<String, String>>, graded: Map<String, Set<String>>,
             readings: () -> List<Reading>, load: (String) -> Paper?): RoundPlan {
        val cards = cards(archive.obj("snapshot"), minutes, System.currentTimeMillis() / 1000, chunks, exam)
        val top = MistakeTags.counts(archive, Review.mistakes(archive).filterNot { it.mastered }).firstOrNull()?.cause
        val mistakes = selectDrill(archive, "", emptySet(), "仅待攻克错题", minutes / 5, { null },
            priorityCause = top?.id.orEmpty(), load = load)
        val tagRows = archive.obj("web_records").obj("mistakeTags")
        val cause = top?.takeIf { c -> mistakes.any { MistakeTags.read(tagRows, it.question.uid)?.tags?.contains(c.id) == true } }
        val draft = archive.obj("web_records").rows("compositions")
            .filter { it.str("draft").isNotBlank() && it.num("completed_at") <= 0 && "selfScore" !in it }
            .maxByOrNull { it.num("updated_at") }
        val focus = if (draft != null) {
            val prompt = draft.str("customPrompt").ifBlank { tasks()[draft.str("uid")]?.str("prompt").orEmpty() }
            RoundFocus.Draft(draft, prompt)
        } else {
            // A cached paper can contain both graded answers and untouched sections.
            // Look for genuinely unfinished work across papers before choosing a fresh one.
            var recommendation: RoundFocus.PracticePart? = null
            fun chooseReading(): RoundFocus.PracticePart? {
                for (key in candidates.sortedBy { answers[it].isNullOrEmpty() }) {
                    val progress = answers[key].orEmpty()
                    if (progress.isEmpty() && recommendation != null) break
                    val paper = load(key) ?: continue
                    val parts = paper.parts.filter { part ->
                        part.type.startsWith("reading") && part.id !in graded[key].orEmpty() && part.items.isNotEmpty() &&
                            part.passages.any { it.text.isNotBlank() } && part.items.all { it.options.isNotEmpty() && !it.answer.isNullOrBlank() }
                    }
                    val partial = parts.firstOrNull { row -> row.items.any { !progress[it.uid].isNullOrBlank() } }
                    if (partial != null) return RoundFocus.PracticePart(paper, partial, progress)
                    if (recommendation == null) recommendation = parts.randomOrNull()?.let {
                        RoundFocus.PracticePart(paper, it, progress)
                    }
                }
                return recommendation
            }
            chooseReading() ?: readings().filter { it.level == exam }.randomOrNull()?.let { RoundFocus.ReadingText(it.title, it.body) }
                ?: sampleReadings.random()
        }
        return RoundPlan(minutes, cards, mistakes, cause?.label.orEmpty(), focus)
    }

    // First launch may be offline with neither downloaded papers nor imported personal readings.
    private val sampleReadings = listOf(
        RoundFocus.ReadingText("The quiet hour", "A library tested a quiet hour at noon. Instead of closing the doors, staff asked visitors to move conversations to the garden. They expected students to welcome the change. In fact, the first group to ask for a longer quiet period was a group of night workers who came in to read before going home. The librarians began asking regular visitors when they used the building and why. Their answers changed the opening hours of two more branches.\n\nWho benefited most unexpectedly, and how did the library respond?"),
        RoundFocus.ReadingText("A different measure", "A community garden used to measure its success by the weight of vegetables it produced. One summer, a long dry spell cut the harvest in half. Yet volunteers taught sixty families how to save seeds and collect rainwater. The following spring, small gardens appeared on balconies throughout the neighbourhood. The organisers now count the people who start gardens of their own, alongside the kilos of vegetables they grow.\n\nWhy did the organisers add a second measure of success?")
    )
}
