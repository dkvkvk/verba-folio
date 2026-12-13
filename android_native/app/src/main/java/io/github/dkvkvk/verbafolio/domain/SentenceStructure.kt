package io.github.dkvkvk.verbafolio.domain

/** Deliberately small offline hints, not a grammar parser. All offsets are UTF-16. */
internal object SentenceStructure {
    enum class Kind { Clause, Logic, Aside }
    private val hints = Regex(
        """(\b(?:provided[ \t]+that|although|though|whereas|while|however|nevertheless|therefore|unless)\b)|""" +
            """(\b(?:that|which|who|whom|whose|where|when|whether|what)\b)|""" +
            """\([^()\r\n]{1,160}\)|—[^—\r\n]{1,160}—|[;；]""", RegexOption.IGNORE_CASE
    )

    fun ranges(text: String) = hints.findAll(text).map {
        it.range to when {
            it.groups[1] != null -> Kind.Logic
            it.groups[2] != null -> Kind.Clause
            else -> Kind.Aside
        }
    }
}
