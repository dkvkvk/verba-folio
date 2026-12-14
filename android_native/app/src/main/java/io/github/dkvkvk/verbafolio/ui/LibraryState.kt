package io.github.dkvkvk.verbafolio.ui

import android.content.Context
import android.net.Uri
import io.github.dkvkvk.verbafolio.data.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import java.io.File

class LibraryState(
    private val scope: CoroutineScope,
    context: Context,
    private val assets: Assets,
    private val papers: PaperRepository,
    private val notify: (String) -> Unit
) {
    private val queue = OfflineQueue(context)
    private val resolver = context.contentResolver
    private val directory = context.filesDir
    val freeBytes = MutableStateFlow<Long?>(null)
    val transfers = queue.transfers.stateIn(scope, SharingStarted.Eagerly, emptyMap())
    val resources = MutableStateFlow<List<Resource>>(emptyList())
    val available = MutableStateFlow<Set<String>>(emptySet())
    val singlesSize = MutableStateFlow(0L)
    val voiceSize = MutableStateFlow(0L)
    private var refreshJob: Job? = null

    init {
        refresh()
        scope.launch {
            transfers.map { updates -> updates.filterValues { !it.active } }.distinctUntilChanged().collect { refresh() }
        }
    }

    // Both previews and enqueue checks use the same pinned catalog and fresh file lengths on IO.
    private fun inventory(ids: Set<String>? = null): List<Resource> = buildList {
        if (ids == null || BANK in ids) {
            val bank = papers.bank
            add(assets.bankResource(if (bank.ready) bank.size() else 0L))
        }
        assets.books.forEach {
            val id = "book:" + it.id
            if (ids == null || id in ids) add(Resource(id, it.name, it.bytes, assets.dictionaryFile(it).length()))
        }
        val tracks = assets.manifest.tracks
        val titles = papers.catalog.filter { it.audio != null }.groupBy { tracks[it.audio]?.filename }
        tracks.values.filter { ids == null || it.filename in ids }.distinctBy { it.filename }
            .sortedWith(compareByDescending<Track> { it.filename.drop(5).take(7) }.thenBy { it.filename }).forEach {
                val related = titles[it.filename].orEmpty()
                val name = related.firstOrNull()?.title ?: "听力录音"
                val label = if (related.size > 1) name + " 等 " + related.size + " 套共用" else name
                add(assets.audioResource(it, label))
            }
    }

    fun refresh() {
        refreshJob?.cancel()
        refreshJob = scope.launch {
            val (snapshot, usable) = withContext(Dispatchers.IO) {
                val entries = inventory()
                val available = papers.cachedKeys()
                val sizes = papers.size() to assets.voices().sumOf(File::length)
                Triple(entries, available, sizes) to OfflineStorage.availableBytes(directory)
            }
            freeBytes.value = usable
            resources.value = snapshot.first
            available.value = snapshot.second
            singlesSize.value = snapshot.third.first
            voiceSize.value = snapshot.third.second
        }
    }

    suspend fun download(ids: Set<String>, wifi: Boolean = false): Boolean = enqueue(ids, wifi)

    private suspend fun enqueue(ids: Set<String>, wifi: Boolean, uri: Uri? = null): Boolean {
        val (rows, usable) = withContext(Dispatchers.IO) { inventory(ids) to OfflineStorage.availableBytes(directory) }
        freeBytes.value = usable
        val updated = rows.associateBy(Resource::id)
        resources.update { old -> old.map { updated[it.id] ?: it } }
        val pending = rows.filterNot { it.ready || transfers.value[it.id]?.active == true }
        if (pending.isEmpty()) return false
        val missing = pending.offlinePlan(localBank = uri != null).shortage(usable)
        if (missing > 0) {
            notify("空间不足，还差约 " + sizeLabel(missing) + "。请减少选择或清理后重试，已存进度保留。")
            return false
        }
        if (uri != null) runCatching {
            resolver.takePersistableUriPermission(uri, android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        pending.forEach { queue.enqueue(it, wifi, uri) }
        return true
    }

    fun import(uri: Uri) {
        scope.launch { enqueue(setOf(BANK), false, uri) }
    }

    fun pause(id: String) = queue.pause(id)

    fun clear(ids: Set<String>) {
        scope.launch {
            try {
                withContext(Dispatchers.IO) {
                    check(ids.none { transfers.value[it]?.active == true }) { "请先暂停正在下载的素材。" }
                    if ("singles" in ids) papers.clearSingles()
                    if ("voices" in ids) assets.voices().forEach { it.delete() }
                    if (BANK in ids) {
                        papers.bank.clear()
                        remove(assets.bankFile)
                    }
                    assets.books.filter { "book:" + it.id in ids }.forEach { remove(assets.dictionaryFile(it)) }
                    assets.manifest.tracks.values.filter { it.filename in ids }.forEach { remove(assets.audioFile(it)) }
                }
                notify("离线素材已清理，学习记录已保留。")
            } catch (failure: Exception) {
                notify(failure.message ?: "清理失败，请重试。")
            } finally { refresh() }
        }
    }

    private fun remove(file: File) {
        for (item in listOf(file, File(file.path + ".part"), File(file.path + ".restart"))) {
            check(!item.exists() || item.delete()) { "素材正在使用，请稍后再试。" }
        }
    }
}
