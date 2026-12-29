package io.github.dkvkvk.verbafolio.ui

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.dkvkvk.verbafolio.data.VerbaApi

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun VerbaCloudCard(session: CloudSession, enabled: Boolean, compact: Boolean = false) {
    val state by session.view.collectAsStateWithLifecycle()
    val prompt by session.prompt.collectAsStateWithLifecycle()
    var open by rememberSaveable { mutableStateOf(false) }
    val manage = state.account.isNotEmpty() || state.waiting || state.lockedFile
    if (compact) {
        FilledTonalButton({ open = true }, enabled = enabled, modifier = Modifier.testTag("home-account")) {
            Text(if (manage) "我的账号" else "登录 / 注册")
        }
    } else StudyCard {
        Text("Verba 云同步", style = MaterialTheme.typography.titleLarge)
        Text(if (state.account.isEmpty()) "首次合并后自动加密保存，断网时先保存到本机。" else state.account,
            style = MaterialTheme.typography.bodyMedium)
        if (state.report.isNotEmpty()) Text(state.report, style = MaterialTheme.typography.bodySmall)
        FilledTonalButton({ open = true }, Modifier.fillMaxWidth(), enabled = enabled) {
            Text(if (manage) "同步与设备管理" else "登录 / 注册")
        }
    }
    if (open) {
        ModalBottomSheet(onDismissRequest = { if (!state.busy) open = false },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
            Column(Modifier.fillMaxWidth().navigationBarsPadding().imePadding().verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(if (manage) "我的账号与云同步" else "登录与注册", Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
                    TextButton({ open = false }, enabled = !state.busy) { Text("关闭") }
                }
                if (state.report.isNotEmpty()) Text(state.report, color = MaterialTheme.colorScheme.primary)
                when {
                    state.waiting -> Button(session::complete, enabled = !state.busy) { Text("完成配对") }
                    state.account.isNotEmpty() -> CloudControls(session, state)
                    !state.lockedFile -> CloudLogin(session, state.busy)
                    else -> Text("请先解锁设备。若无法读取旧授权，可清除本机授权后重新登录。")
                }
                if (state.waiting || state.account.isNotEmpty() || state.lockedFile) {
                    var leave by remember { mutableStateOf(false) }
                    TextButton({ leave = true }, enabled = !state.busy) {
                        Text(if (state.waiting) "取消配对" else "退出本机")
                    }
                    if (leave) AlertDialog(onDismissRequest = { leave = false }, title = { Text("退出本机？") },
                        text = { Text("本机学习档案会保留，登录授权与已记住的同步口令将清除。") },
                        confirmButton = { Button({ leave = false; session.leave() }) { Text("确认退出") } },
                        dismissButton = { TextButton({ leave = false }) { Text("取消") } })
                }
                Spacer(Modifier.height(12.dp))
            }
        }
    }
    if (state.code.isNotEmpty()) {
        AlertDialog(onDismissRequest = {}, title = { Text(if (state.recovery) "请单独保存恢复码" else "一次性配对码") },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                    Text(if (state.recovery) "仅显示一次。可用于重设登录密码，无法找回档案同步口令。" else "5 分钟内有效。请在「设备与申请」中核对并批准。")
                    SelectionContainer { Text(state.code, style = MaterialTheme.typography.titleMedium) }
                }
            }, confirmButton = { Button(session::dismissCode) { Text(if (state.recovery) "已妥善保存" else "知道了") } })
    }
    CloudQuestions(prompt)
    DisposableEffect(session) { onDispose { session.prompt.value?.cancel() } }
}

@Composable
private fun PasswordInput(value: String, caption: String, enabled: Boolean, update: (String) -> Unit) {
    OutlinedTextField(value, update, Modifier.fillMaxWidth(), enabled = enabled, label = { Text(caption) },
        visualTransformation = PasswordVisualTransformation(), singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password))
}

@Composable
private fun CloudLogin(session: CloudSession, busy: Boolean) {
    var url by remember { mutableStateOf(VerbaApi.DEFAULT_SERVICE) }
    var name by remember { mutableStateOf("Android 手机") }
    var advanced by remember { mutableStateOf(false) }
    var mode by remember { mutableIntStateOf(0) }
    var user by remember { mutableStateOf("") }
    var password by remember(mode) { mutableStateOf("") }
    var repeat by remember(mode) { mutableStateOf("") }
    var invite by remember(mode) { mutableStateOf("") }
    var stay by remember { mutableStateOf(true) }
    var confirm by remember { mutableStateOf(false) }
    fun changeService(address: String) {
        if (address != url) {
            url = address
            password = ""; repeat = ""; invite = ""
        }
    }
    val custom = url.trim() != VerbaApi.DEFAULT_SERVICE
    FlowRow(horizontalArrangement = Arrangement.spacedBy(7.dp)) {
        listOf("账号登录", "注册 / 重设", "设备配对").forEachIndexed { index, label ->
            FilterChip(mode == index, { mode = index }, { Text(label) }, enabled = !busy)
        }
    }
    if (mode == 1) Text("新账号使用邀请码，重设密码使用恢复码。登录密码和同步口令请分开设置。",
        style = MaterialTheme.typography.bodySmall)
    if (custom) Text("自定义服务 · " + url.trim().ifBlank { "未填写地址" },
        color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.bodySmall)
    if (mode != 2) {
        OutlinedTextField(user, { user = it.take(32) }, Modifier.fillMaxWidth(), enabled = !busy,
            label = { Text("用户名") }, singleLine = true, placeholder = { Text("3–32 个字，支持中文") })
        PasswordInput(password, if (mode == 1) "登录密码（15–128 位）" else "登录密码", !busy) { password = it }
        if (mode == 1) PasswordInput(repeat, "确认登录密码", !busy) { repeat = it }
    }
    if (mode != 0) PasswordInput(invite, if (mode == 1) "邀请码或恢复码" else "配对、邀请或恢复码", !busy) { invite = it }
    if (mode == 1 && repeat.isNotEmpty() && repeat != password) Text("两次登录密码不一致。", color = MaterialTheme.colorScheme.error)
    Toggle("保持登录（公用设备请关闭）", stay, !busy) { stay = it }
    fun send() {
        session.connect(url, name, mode, user, password, invite, stay)
        password = ""; repeat = ""; invite = ""
    }
    Button({ if (invite.trim().startsWith("recover-")) confirm = true else send() }, Modifier.fillMaxWidth(),
        enabled = !busy && url.isNotBlank() && name.isNotBlank() && (mode == 0 || invite.isNotBlank()) &&
            (mode == 2 || user.isNotBlank() && password.isNotBlank()) && (mode != 1 || password == repeat)) {
        Text(listOf("登录", "注册或重设密码", "连接设备")[mode])
    }
    TextButton({ advanced = !advanced }, enabled = !busy && url.isNotBlank() && name.isNotBlank()) {
        Text(if (advanced) "收起高级设置" else "高级设置")
    }
    if (advanced) {
        Text("仅自建服务需要更改地址。更改地址会清空密码和验证码。", style = MaterialTheme.typography.bodySmall)
        OutlinedTextField(url, ::changeService, Modifier.fillMaxWidth(), enabled = !busy, label = { Text("服务地址") },
            placeholder = { Text("https://…") }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri))
        OutlinedTextField(name, { name = it.take(48) }, Modifier.fillMaxWidth(), enabled = !busy,
            label = { Text("设备名称") }, singleLine = true)
        TextButton({ changeService(VerbaApi.DEFAULT_SERVICE); name = "Android 手机" }, enabled = !busy) { Text("恢复默认设置") }
    }
    if (confirm) AlertDialog(onDismissRequest = { confirm = false }, title = { Text("使用恢复码") },
        text = { Text("将撤销所有旧设备和旧密码。重设密码请使用注册入口和原用户名。仍需原同步口令才能解密。") },
        confirmButton = { Button({ confirm = false; send() }) { Text("恢复设备访问") } },
        dismissButton = { TextButton({ confirm = false }) { Text("取消") } })
}

@Composable
private fun Toggle(label: String, value: Boolean, enabled: Boolean, change: (Boolean) -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
        Text(label, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
        Switch(value, change, enabled = enabled)
    }
}

@Composable
private fun CloudControls(session: CloudSession, state: CloudView) {
    var secret by remember { mutableStateOf("") }
    var repeated by remember { mutableStateOf("") }
    var selected by remember { mutableStateOf<CloudAction?>(null) }
    val enabled = !state.busy
    fun sync(version: Long? = null) {
        session.sync(secret, repeated, version)
        secret = ""; repeated = ""
    }
    Text(state.account, style = MaterialTheme.typography.bodySmall)
    PasswordInput(secret, if (state.unlocked) "同步口令（已解锁）" else "同步口令（仅在本机解密）", enabled) { secret = it }
    if (!state.unlocked) PasswordInput(repeated, "首次创建请再次输入", enabled) { repeated = it }
    Button({ sync() }, Modifier.fillMaxWidth(), enabled = enabled) { Text("预览并同步") }
    if (state.stays) Toggle("用设备密钥记住同步口令", state.remember, enabled) {
        session.settings(it, state.automatic, state.background)
    }
    Toggle(if (state.unlocked) "前台自动同步" else "前台自动同步（先确认一次合并）", state.automatic, enabled && state.unlocked) {
        session.settings(state.remember, it, state.background)
    }
    if (state.remember && state.automatic) Toggle("联网后允许后台续传", state.background, enabled) {
        session.settings(state.remember, state.automatic, it)
    }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        listOf("history" to "历史版本", "pair" to "生成配对码", "devices" to "设备与申请").forEach { (key, label) ->
            OutlinedButton({ session.manage(key) }, enabled = enabled) { Text(label) }
        }
    }
    state.items.forEach { item ->
        TextButton({ if (item.kind == "history") sync(item.key.toLong()) else selected = item },
            enabled = enabled && item.kind != "self") { Text(item.title) }
    }
    selected?.let { item ->
        AlertDialog(onDismissRequest = { selected = null }, title = { Text("核对设备") }, text = { Text(item.title) },
            confirmButton = { Button({ selected = null; session.manage(item.kind, item.key) }) { Text("确认操作") } },
            dismissButton = { TextButton({ selected = null }) { Text("取消") } })
    }
}

@Composable
private fun CloudQuestions(prompt: CloudPrompt?) {
    val save = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/json")) {
        (prompt as? CloudPrompt.Save)?.answer?.complete(it)
    }
    when (prompt) {
        is CloudPrompt.Confirm -> AlertDialog(onDismissRequest = prompt::cancel, title = { Text("Verba 云同步预览") },
            text = { Text(prompt.summary.description, Modifier.verticalScroll(rememberScrollState())) },
            confirmButton = { Button({ prompt.answer.complete(true) }) { Text(if (prompt.restore) "备份并恢复" else "确认合并") } },
            dismissButton = { TextButton(prompt::cancel) { Text("取消") } })
        is CloudPrompt.Save -> AlertDialog(onDismissRequest = prompt::cancel, title = { Text("保存当前加密档案") },
            text = { Text("选择备份位置，写入成功后才会恢复所选记录。") },
            confirmButton = { Button({ save.launch("verba-before-recovery.json") }) { Text("选择位置") } },
            dismissButton = { TextButton(prompt::cancel) { Text("取消") } })
        is CloudPrompt.Select -> {
            var query by remember { mutableStateOf("") }
            AlertDialog(onDismissRequest = prompt::cancel, title = { Text("选择要找回的记录") },
                text = {
                    Column {
                        OutlinedTextField(query, { query = it }, label = { Text("筛选记录") }, singleLine = true)
                        val visible = remember(query, prompt) { prompt.options.filter { it.description.contains(query, true) } }
                        LazyColumn(Modifier.heightIn(max = 300.dp)) {
                            items(visible) { item -> TextButton({ prompt.answer.complete(item) }) { Text(item.description) } }
                        }
                    }
                }, confirmButton = { TextButton(prompt::cancel) { Text("取消") } })
        }
        null -> Unit
    }
}
