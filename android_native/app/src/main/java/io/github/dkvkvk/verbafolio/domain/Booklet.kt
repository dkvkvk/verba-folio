package io.github.dkvkvk.verbafolio.domain

import kotlinx.serialization.json.*

internal data class Leaf(val title: String, val lines: List<String>, val highlight: String? = null)
internal data class ChapterPages(val name: String, val cards: List<Leaf>)

private fun examKey(key: String) = when {
    key.startsWith("cet4-") -> "cet4"
    "kaoyan" in key -> "kaoyan"
    else -> "cet6"
}

internal fun booklet(archive: JsonObject, entries: List<ExamTerm>, exam: String, days: Int,
    modules: Set<String>, solutions: Boolean, tasks: Map<String, JsonObject>, now: Long = System.currentTimeMillis()/1000,
    load: (String) -> Paper?): List<ChapterPages> {
    val pages = mutableListOf<ChapterPages>()
    val records = archive.obj("web_records")
    fun recent(stamp: Double) = days == 0 || stamp >= now - days*86400L
    fun matches(r: JsonObject) = r.str("exam").ifBlank { examKey(r.str("paper_key")) } == exam
    fun group(name: String, rows: List<Leaf>) {
        if (rows.isNotEmpty()) pages += ChapterPages(name,rows)
    }
    if ("wrong" in modules) {
        val wrong = Review.mistakes(archive).filter {
            val native = localTime(it.record.str("last_wrong_at")) / 1000.0
            !it.mastered && examKey(it.key) == exam && recent(it.record.num("submitted_at", native))
        }
        val cards = mutableListOf<Leaf>()
        for ((key, items) in wrong.groupBy { it.key }) {
            val paper = load(key)
            val sections = paper?.parts.orEmpty().flatMap { part -> part.items.map { it.uid to part } }.toMap()
            val shown = mutableSetOf<String>()
            for (item in items.sortedBy { it.record.num("q_no") }) {
                val part = sections[item.uid]
                val q = part?.items?.find { it.uid == item.uid }
                if (part != null && shown.add(part.id)) {
                    val audio = part.type == "listening"
                    val content = if (audio) {
                        if (solutions) paper?.transcript.orEmpty() else ""
                    } else part.passages.joinToString("\n\n") { it.text }
                    if (content.isNotBlank()) cards += Leaf(key + " · " + if (audio) "听力原文" else part.title, listOf(content))
                }
                val stem = q?.stem ?: item.record.str("stem").ifBlank { "请先缓存原卷以查看题干" }
                cards += Leaf(key + " · " + item.number, buildList {
                    add(stem)
                    q?.options?.forEach { add(it.key+". "+it.label) }
                    if (solutions) {
                        add("答案 " + (q?.answer ?: item.record.str("answer")))
                        add(q?.explanation.orEmpty())
                    } else add("我的选择 __________")
                })
            }
        }
        group("待攻克错题", cards)
        if (solutions) group("错因防坑 Top 3", MistakeTags.counts(archive, wrong).take(3).map {
            Leaf(it.cause.label + " · " + it.count + " 题", listOf(it.cause.tip))
        })
    }
    if ("highlights" in modules) {
        val colors = mapOf("yellow" to "黄", "green" to "绿", "blue" to "蓝")
        group("长难句与札记", Review.highlights(archive).map { it.record }
            .filter { matches(it) && recent(it.num("updated_at")) }.map {
                Leaf(colors[it.str("color")].orEmpty()+" · "+it.str("paper_key"),
                    listOf(it.str("text"), if (solutions) it.str("note") else "札记 __________"),it.str("color"))
            })
    }
    if ("words" in modules) {
        val index = entries.associateBy { it.term }
        val cards = archive.obj("snapshot").rows("vocabulary")
        val known = knownWords(cards, archive.obj("snapshot").obj("vocab_study"))
        val selected = linkedMapOf<String,Leaf>()
        fun add(word: Word, source: JsonObject?) {
            val key = Practice.wordKey(word.term)
            val e = index[key]
            if (key in known || key in selected) return
            selected[key] = Leaf(word.term, listOf(word.us.ifBlank { word.uk.ifBlank { e?.usphone.orEmpty() } },
                if (solutions) word.meaning.ifBlank { e?.meaning.orEmpty() } else "释义 __________",
                e?.example ?: source?.str("sentence").orEmpty(), e?.paper_key ?: source?.str("paper_key").orEmpty()))
        }
        for (c in cards) {
            if (!recent(maxOf(c.num("added_at"), c.num("updated_at"), c.num("reviewed_at")))) continue
            val source = c.rows("contexts").firstOrNull(::matches)
            if (source != null || c.str("exam") == exam || Practice.wordKey(c.str("term")) in index) add(c.word(),source)
        }
        if (days == 0) entries.asSequence().filterNot { it.term in known }.take(50).forEach { add(Word(it.term,it.meaning,it.usphone,it.ukphone),null) }
        group("生词与高频词",selected.values.toList())
    }
    if ("writing" in modules) {
        group("写译润色与复盘",records.rows("compositions").filter {
            matches(it) && it.num("selfScore") >= 10 && recent(it.num("updated_at"))
        }.sortedByDescending { it.num("updated_at") }.map { r ->
            val prompt = r.str("customPrompt").ifBlank { tasks[r.str("uid")]?.str("prompt") ?: r.str("uid") }
            Leaf(r.str("paper_key"), buildList {
                add(prompt)
                if (solutions) {
                    add(r.rows("revisions").lastOrNull()?.str("text") ?: r.str("draft"))
                    add(examDimensions.mapIndexed { i,name -> name+" "+(r.items("rubric").getOrNull(i) ?: "—") }.joinToString(" · "))
                    add(r.str("reflection"))
                } else add("重写 ____________________")
            })
        })
    }
    return pages
}

internal fun bookletMarkdown(groups: List<ChapterPages>): String = buildString {
    fun md(s: String) = s.replace("&","&amp;").replace("<","&lt;").replace(">","&gt;")
        .replace(Regex("""[\\*_#\[\]()\x60!|~]""")) { "\\" + it.value }.replace("\n", "  \n")
    appendLine("# 考前速记册\n")
    for (g in groups) {
        appendLine("## "+md(g.name)+"\n")
        for (c in g.cards) {
            appendLine("### "+md(c.title))
            c.lines.filter(String::isNotBlank).forEach { appendLine(md(it)+"  ") }
            appendLine()
        }
    }
}

internal fun tsvCell(value: String): String {
    val clean = value.replace(Regex("[\\x00-\\x1f]+"), " ").trim().trimStart('\uFEFF').trimStart()
    return if (clean.firstOrNull() in listOf('=', '+', '-', '@')) "'$clean" else clean
}

internal fun ankiTsv(archive: JsonObject, entries: List<ExamTerm>, extras: List<String>): String = buildString {
    val index = entries.associateBy { it.term }
    val notes = archive.obj("snapshot").obj("study").rows("notes").associate {
        it.str("uid") to it.str("text")
    } + archive.obj("web_records").rows("notes").associate {
        it.str("uid").ifBlank { it.str("paper_key") } to it.str("note")
    }
    appendLine((listOf("Word","Meaning","Phonetic","Tags") + extras).joinToString("\t"))
    for (c in archive.obj("snapshot").rows("vocabulary")) {
        val e = index[Practice.wordKey(c.str("term"))]
        val ctx = c.rows("contexts").firstOrNull()
        val personal = c.rows("contexts").firstNotNullOfOrNull { source ->
            source.str("note").takeIf { it.isNotBlank() } ?: notes[source.str("uid")] ?: notes[source.str("paper_key")]
        }
        val fields = mapOf("example" to (e?.example ?: ctx?.str("sentence")),
            "frequency" to e?.let { "考频_"+it.count },
            "note" to c.str("note").ifBlank { personal ?: notes[e?.paper_key].orEmpty() })
        val data = listOf(c.str("term"), c.str("meaning"), c.str("usphone").ifBlank { c.str("ukphone") },
            c.items("tags").filterIsInstance<JsonPrimitive>().joinToString(" ") { it.content }) + extras.map { fields[it].orEmpty() }
        appendLine(data.joinToString("\t", transform = ::tsvCell))
    }
}
