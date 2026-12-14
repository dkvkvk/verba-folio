package io.github.dkvkvk.verbafolio.ui

import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.dkvkvk.verbafolio.domain.*
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

@Composable
internal fun PersonalReading(model: FolioModel, close: () -> Unit) {
    BackHandler { close() }
    val articles by produceState<List<Reading>?>(null) {
        value = withContext(Dispatchers.IO) { model.readings.list() }
    }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) {
        if (it != null) model.importReading(uri = it)
    }
    var title by rememberSaveable { mutableStateOf("") }
    var text by rememberSaveable { mutableStateOf("") }
    var translation by rememberSaveable { mutableStateOf("") }
    var category by rememberSaveable { mutableStateOf("") }
    var error by remember { mutableStateOf("") }
    val words = remember(text) { Reading.wordCount(text) }
    LazyColumn(Modifier.fillMaxSize().imePadding(), contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)) {
        item {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                TextButton(close) { Text("返回文库") }
                TextButton({ picker.launch(arrayOf("application/json", "text/plain")) }) { Text("导入短文 JSON") }
            }
            Heading("快速导入英文短文", "短文仅保存在本机，可单独导出 JSON。")
        }
        item {
            OutlinedTextField(title, { title = it }, Modifier.fillMaxWidth().testTag("reading-title"),
                label = { Text("标题") }, singleLine = true)
        }
        item {
            OutlinedTextField(text, { text = it }, Modifier.fillMaxWidth().testTag("reading-body"),
                label = { Text("英文正文 · 换行分段") }, minLines = 5, maxLines = 10)
            Text("$words 词 · 约 " + (words + 179) / 180 + " 分钟")
        }
        item {
            OutlinedTextField(translation, { translation = it }, Modifier.fillMaxWidth(),
                label = { Text("参考译文（选填）") }, maxLines = 5)
        }
        item {
            OutlinedTextField(category, { category = it }, Modifier.fillMaxWidth(),
                label = { Text("分类标签（选填）") }, singleLine = true)
        }
        item {
            if (error.isNotEmpty()) Text(error, color = MaterialTheme.colorScheme.error)
            Button({
                try {
                    model.importReading(Reading.create(title, text, model.exam.value, translation, category))
                } catch (failure: IllegalArgumentException) {
                    error = failure.message.orEmpty()
                }
            }, enabled = words > 0 && title.isNotBlank()) { Text("保存并精读") }
        }
        item { Text("个人精读篇目", style = MaterialTheme.typography.titleMedium) }
        if (articles?.isEmpty() == true) item { Text("粘贴第一篇英文短文，或导入已保存的短文 JSON。") }
        items(articles.orEmpty(), key = Reading::id) { entry ->
            OutlinedButton({ model.openReading(entry) }, Modifier.fillMaxWidth()) {
                Text(entry.title + "\n" + entry.summary)
            }
        }
    }
}

@Composable
internal fun ReadingDesk(model: FolioModel, paper: Paper, article: Reading) {
    BackHandler { model.closePaper() }
    val archive by model.archive.collectAsStateWithLifecycle()
    val marks = remember(archive, article.key) {
        archive.obj("web_records").rows("highlights").filter { it.str("paper_key") == article.key && it.str("deleted") != "true" }
    }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/json")) {
        if (it != null) model.exportReading(article, it)
    }
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            TextButton(model::closePaper) { Text("返回") }
            TextButton({ picker.launch(article.id + ".json") }) { Text("导出短文 JSON") }
        }
        Column(Modifier.padding(horizontal = 16.dp)) {
            Text(article.title, style = MaterialTheme.typography.titleLarge, maxLines = 2)
            Text(article.summary, style = MaterialTheme.typography.bodySmall)
        }
        PassagePane(paper.parts.single(), marks, model, 0, graded = true, translation = article.translation) {}
    }
}
