package io.github.dkvkvk.verbafolio.ui

import android.content.ActivityNotFoundException
import android.content.Intent
import androidx.core.net.toUri
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.dkvkvk.verbafolio.domain.*
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject

internal fun openVideo(clip: VideoClip, launch: (String) -> Unit) {
    try {
        launch(clip.deepLink())
    } catch (_: ActivityNotFoundException) {
        launch(clip.mobile())
    } catch (_: SecurityException) {
        launch(clip.mobile())
    }
}

/** Mounted only in reviewed answers. No network or index IO until the learner asks. */
@Composable
internal fun VideoGuide(model: FolioModel, target: VideoTarget) {
    val drill by model.drill.collectAsStateWithLifecycle()
    if (drill?.submitted == false) return
    var expanded by remember(target) { mutableStateOf(false) }
    TextButton({ expanded = !expanded }, Modifier.testTag("video-guide:" + target.uid)) {
        Text(if (expanded) "收起视频讲解" else "B 站视频讲解")
    }
    if (!expanded) return
    val context = LocalContext.current
    val archive by model.archive.collectAsStateWithLifecycle()
    val rows = archive.obj("web_records").rows("videoLinks")
    val index by produceState(JsonObject(emptyMap()), context) {
        value = withContext(Dispatchers.IO) {
            runCatching {
                context.assets.open("video-guides.json").bufferedReader().use { Json.parseToJsonElement(it.readText()).jsonObject }
            }.getOrDefault(JsonObject(emptyMap()))
        }
    }
    val hit = VideoGuides.resolve(target, rows, index)
    val personal = rows.filterNot { it.str("deleted") == "true" }.associateBy { it.str("key") }
    var scope by remember(target) { mutableStateOf(hit?.key?.takeIf { it in personal } ?: target.scopes.first().first) }
    val previous = personal[scope]?.let(VideoGuides::clip)
    var input by remember(scope, previous) { mutableStateOf(previous?.url().orEmpty()) }
    var error by remember(scope, previous) { mutableStateOf("") }
    fun open(url: String, clip: VideoClip? = null) {
        fun launch(destination: String) = context.startActivity(Intent(Intent.ACTION_VIEW, destination.toUri()))
        try { if (clip != null) openVideo(clip, ::launch) else launch(url) }
        catch (_: ActivityNotFoundException) { error = "未找到可打开链接的应用。" }
        catch (_: SecurityException) { error = "无法打开，请检查默认浏览器设置。" }
    }
    OutlinedCard(Modifier.fillMaxWidth()) {
        Column(Modifier.fillMaxWidth().padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            if (hit != null) {
                val v = hit.clip
                Text(listOf(hit.source, v.title.ifBlank { v.bvid }, v.uploader, "P" + v.p + " · " + v.t + " 秒")
                    .filter(String::isNotEmpty).joinToString(" / "))
                Button({ open(v.mobile(), v) }) { Text("在 B 站打开") }
            } else Text("暂无指定讲解，可尝试搜索或绑定视频。")
            TextButton({ open(target.searchUrl()) }) { Text("去 B 站搜索") }
            Text("管理绑定", style = MaterialTheme.typography.titleSmall)
            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                target.scopes.forEach { (key, name) ->
                    FilterChip(scope == key, { scope = key }, { Text(name) })
                }
            }
            OutlinedTextField(input, { input = it; error = "" }, Modifier.testTag("video-input"), label = { Text("BV 号或完整链接") },
                supportingText = { Text(error.ifBlank { "可含 ?p=2&t=1m30s" }) }, isError = error.isNotEmpty(), maxLines = 3)
            Row {
                TextButton({
                    try { model.videoLink(scope, VideoGuides.parse(input)) }
                    catch (failure: IllegalArgumentException) { error = failure.message.orEmpty() }
                }) { Text("保存绑定") }
                if (previous != null) TextButton({ model.videoLink(scope, null) }) { Text("删除绑定") }
            }
        }
    }
}
