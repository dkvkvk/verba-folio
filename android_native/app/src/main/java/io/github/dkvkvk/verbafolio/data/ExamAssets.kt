package io.github.dkvkvk.verbafolio.data

import io.github.dkvkvk.verbafolio.domain.ExamTerm
import kotlinx.serialization.json.*
import java.security.MessageDigest

internal class ExamAssets(private val assets: Assets) {
    val terms by lazy { Json.decodeFromString<Map<String,List<ExamTerm>>>(assets.asset("exam-freq.json")) }
    val tasks by lazy { Json.parseToJsonElement(assets.asset("writing-tasks.json")).jsonArray.filterIsInstance<JsonObject>()
        .associateBy { it.getValue("uid").jsonPrimitive.content } }

    fun saveDeck(name: String, rows: List<ExamTerm>): Book {
        val canonical = JsonArray(rows.map { e ->
            JsonArray(listOf(e.term,e.meaning,e.usphone,e.ukphone).map(::JsonPrimitive))
        })
        val digest = MessageDigest.getInstance("SHA-256").digest(canonical.toString().encodeToByteArray())
        val hex = "0123456789abcdef"
        val id = buildString {
            append("local-")
            for (byte in digest) { append(hex[(byte.toInt() shr 4) and 15]); append(hex[byte.toInt() and 15]) }
        }
        val book = Book(id,name,rows.size,"")
        val contents = JsonArray(rows.map { row -> buildJsonObject {
            put("name",row.term); put("trans",row.meaning); put("usphone",row.usphone); put("ukphone",row.ukphone)
        } })
        Assets.writeAtomic(assets.dictionaryFile(book),contents.toString().encodeToByteArray())
        return book
    }
}
