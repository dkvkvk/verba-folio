package io.github.dkvkvk.verbafolio.data

import io.github.dkvkvk.verbafolio.domain.Reading
import java.io.File

/** Separate from disposable paper caches. Articles leave the device only via explicit JSON export. */
internal class ReadingLibrary(private val dir: File) {
    fun load(key: String): Reading? {
        require(Regex("custom-[a-z0-9][a-z0-9_-]{0,63}").matches(key))
        val file = File(dir, "$key.json")
        if (!file.isFile) return null
        require(file.length() <= LIMIT)
        return Reading.parse(Crypto.parse(file.readBytes(), LIMIT)).also { require(it.key == key) }
    }

    fun list() = dir.listFiles().orEmpty().filter { it.extension == "json" }
        .sortedByDescending { it.lastModified() }.mapNotNull { runCatching { load(it.nameWithoutExtension) }.getOrNull() }

    @Synchronized fun save(article: Reading) {
        val current = load(article.key)
        check(current == null || current == article) { "该篇目 ID 已存在，未覆盖本地内容。" }
        if (current != null) return
        check(dir.isDirectory || dir.mkdirs()) { "无法建立个人短文目录。" }
        Assets.writeAtomic(File(dir, article.key + ".json"), Crypto.bytes(article.wire(), LIMIT))
    }

    companion object { const val LIMIT = 1024 * 1024 }
}
