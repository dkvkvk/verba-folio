package io.github.dkvkvk.verbafolio.domain

import kotlinx.serialization.json.*

internal data class Chunk(val key: String, val expr: String, val kind: String,
    val common: String, val meaning: String, val example: String, val exams: Set<String>) {
    val label get() = if (kind == "polysemy") "熟词僻义" else "固定搭配"
    val definition get() = "考场义：$meaning；常见义：$common"
}

internal data class ChunkHit(val range: IntRange, val entry: Chunk) {
    fun sentence(text: String) = sentenceAround(text, range)
}

/** Retain the containing sentence while keeping the match inside an oversized context. */
internal fun sentenceAround(text: String, range: IntRange): String {
    val stops = ".!?\n。！？".toCharArray()
    val start = (text.lastIndexOfAny(stops, range.first - 1) + 1).coerceAtLeast(range.first - 340)
    val stop = if (text[range.last] in stops) range.last else text.indexOfAny(stops, range.last + 1)
    val end = if (stop < 0) text.length else stop + 1
    return text.substring(start, end.coerceAtMost(start + 800)).trim()
}

/** Index by first token so long texts need only one scan plus a few bounded comparisons. */
internal class Collocations private constructor(val entries: List<Chunk>) {
    private data class Pattern(val entry: Chunk) {
        val words = entry.expr.split(' ')
        val gap = words.indexOf("...")

        /** A wildcard consumes 1–5 words. Never cross punctuation, a newline or a paragraph. */
        fun end(text: String, tokens: List<MatchResult>, start: Int): Int {
            for (skip in 1..(if (gap < 0) 1 else 5)) {
                val size = words.size + skip - 1
                if (start + size > tokens.size) break
                var j = 1
                while (j < size) {
                    val prev = tokens[start + j - 1]
                    val current = tokens[start + j]
                    if ((prev.range.last + 1 until current.range.first).any { text[it] != ' ' && text[it] != '\t' }) break
                    if (gap >= 0 && j in gap until gap + skip) {
                        if (current.value.first().lowercaseChar() !in 'a'..'z') break
                    } else {
                        val k = if (gap >= 0 && j > gap) j - skip + 1 else j
                        if (!words[k].equals(current.value, ignoreCase = true)) break
                    }
                    j++
                }
                if (j == size) return tokens[start + size - 1].range.last
            }
            return -1
        }
    }
    private val byStart = entries.map(::Pattern).groupBy { it.words.first() }
    fun matches(text: String, exam: String = ""): List<ChunkHit> = buildList {
        val tokens = token.findAll(text).toList()
        var next = 0
        for ((i, word) in tokens.withIndex()) {
            if (word.range.first < next) continue
            val candidates = byStart[word.value.lowercase()] ?: continue
            var best: ChunkHit? = null
            for (pattern in candidates) {
                if (exam.isNotBlank() && exam !in pattern.entry.exams) continue
                val end = pattern.end(text, tokens, i)
                if (end > (best?.range?.last ?: -1)) best = ChunkHit(word.range.first..end, pattern.entry)
            }
            if (best != null) {
                add(best)
                next = best.range.last + 1
            }
        }
    }

    companion object {
        private val token = Regex("""[A-Za-z0-9_]+(?:['’-][A-Za-z0-9_]+)*""")
        fun parse(source: String): Collocations {
            val data = Json.parseToJsonElement(source).jsonObject
            require(data["version"] == JsonPrimitive(1))
            val entries = data.rows("items").map { row ->
                require(row.str("kind") in setOf("polysemy", "collocation"))
                require(listOf("key","expr","common","examMeaning","example").all { row.str(it).isNotBlank() })
                val exams = row.items("exams").map { it.jsonPrimitive.content }.toSet()
                require(exams.isNotEmpty() && exams.all { it in setOf("cet4", "cet6", "kaoyan") })
                Chunk(row.str("key"), row.str("expr"), row.str("kind"), row.str("common"),
                    row.str("examMeaning"), row.str("example"), exams)
            }
            require(entries.isNotEmpty() && entries.distinctBy { it.key }.size == entries.size)
            return Collocations(entries)
        }
    }
}
