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
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.dkvkvk.verbafolio.data.LoginDevice
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun VerbaCloudCard(session: CloudSession, enabled: Boolean, compact: Boolean = false) {
    val state by session.view.collectAsStateWithLifecycle()
    val prompt by session.prompt.collectAsStateWithLifecycle()
    var open by rememberSaveable { mutableStateOf(false) }
    val manage = state.account.isNotEmpty() || state.lockedFile
    if (compact) {
        FilledTonalButton({ open = true }, enabled = enabled, modifier = Modifier.testTag("home-account")) {
            Text(if (manage) "我的账号" else "登录 / 注册")
        }
    } else StudyCard {
        Text("Verba 云同步", style = MaterialTheme.typography.titleLarge)
        Text(if (state.account.isEmpty()) "登录后自动同步，断网时先保存到本机。" else state.account,
            style = MaterialTheme.typography.bodyMedium)
        if (state.report.isNotEmpty()) Text(state.report, style = MaterialTheme.typography.bodySmall)
        FilledTonalButton({ open = true }, Modifier.fillMaxWidth(), enabled = enabled) {
            Text(if (manage) "我的账号" else "登录 / 注册")
        }
    }
    if (open) {
        ModalBottomSheet(onDismissRequest = { if (!state.busy || state.checking) open = false },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
            Column(Modifier.fillMaxWidth().navigationBarsPadding().imePadding().verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(if (manage) "我的账号" else "登录与注册", Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
                    TextButton({ open = false }, enabled = !state.busy || state.checking) { Text("关闭") }
                }
                if (state.report.isNotEmpty()) Text(state.report, color = MaterialTheme.colorScheme.primary)
                when {
                    state.account.isNotEmpty() -> {
                        CloudControls(session, state)
                    }
                    !state.lockedFile -> CloudLogin(session, state.busy)
                    else -> Text("请先解锁设备。若无法读取旧授权，可清除本机授权后重新登录。")
                }
                if (manage) {
                    var leave by remember { mutableStateOf(false) }
                    TextButton({ leave = true }, enabled = !state.busy) {
                        Text("退出登录")
                    }
                    if (leave) AlertDialog(onDismissRequest = { leave = false }, title = { Text("退出本机？") },
                        text = { Text("本机学习档案会保留，登录授权将清除。") },
                        confirmButton = { Button({ leave = false; session.leave() }) { Text("确认退出") } },
                        dismissButton = { TextButton({ leave = false }) { Text("取消") } })
                }
                Spacer(Modifier.height(12.dp))
            }
        }
    }
    if (state.code.isNotEmpty()) {
        AlertDialog(onDismissRequest = {}, title = { Text("请单独保存恢复码") },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                    Text("仅显示一次。忘记密码时请使用此恢复码，旧恢复码失效。")
                    SelectionContainer { Text(state.code, style = MaterialTheme.typography.titleMedium) }
                }
            }, confirmButton = { Button(session::dismissCode) { Text("已妥善保存") } })
    }
    CloudQuestions(prompt)
    DisposableEffect(session) { onDispose { session.prompt.value?.cancel() } }
}

@Composable
private fun PasswordInput(value: String, caption: String, enabled: Boolean, update: (String) -> Unit) {
    var visible by remember(caption, enabled) { mutableStateOf(false) }
    val action = if (visible) "隐藏" else "显示"
    OutlinedTextField(value, update, Modifier.fillMaxWidth(), enabled = enabled, label = { Text(caption) },
        trailingIcon = {
            TextButton({ visible = !visible }, enabled = enabled,
                modifier = Modifier.semantics { contentDescription = action + caption.substringBefore("（") }) {
                Text(action)
            }
        },
        visualTransformation = if (visible) VisualTransformation.None else PasswordVisualTransformation(), singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password))
}

@Composable
private fun CloudLogin(session: CloudSession, busy: Boolean) {
    var mode by remember { mutableIntStateOf(0) }
    val login = mode == 0
    val reset = mode == 2
    var user by remember { mutableStateOf("") }
    var password by remember(mode) { mutableStateOf("") }
    var repeat by remember(mode) { mutableStateOf("") }
    var code by remember(mode) { mutableStateOf("") }
    val policy by session.registrationEmail.collectAsStateWithLifecycle()
    val needsEmail = mode == 1 && policy == true
    var email by remember(mode) { mutableStateOf("") }
    var pin by remember(mode, email, code) { mutableStateOf("") }
    var stay by remember { mutableStateOf(true) }
    if (!login) Text(
        if (reset) "输入原用户名和上次保存的恢复码。重置后其他设备需重新登录。"
        else "注册后请保存恢复码，忘记密码时需要用到。",
        style = MaterialTheme.typography.bodySmall,
    )
    OutlinedTextField(user, { user = it.take(if (login) 254 else 32) }, Modifier.fillMaxWidth(), enabled = !busy,
        label = { Text(if (login) "用户名或邮箱" else "用户名") }, singleLine = true,
        placeholder = { Text(if (login) "输入用户名或邮箱" else "3–32 个字，支持中文") })
    PasswordInput(password, if (login) "登录密码" else if (reset) "新密码（6–128 位）" else "登录密码（6–128 位）", !busy) { password = it }
    val validPassword = password.codePointCount(0, password.length) in 6..128
    val validCode = login || code.trim().startsWith(if (reset) "recover-" else "invite-")
    if (!login) {
        PasswordInput(repeat, if (reset) "确认新密码" else "确认登录密码", !busy) { repeat = it }
        PasswordInput(code, if (reset) "恢复码" else "邀请码", !busy) { code = it }
        if (needsEmail) {
            val resendAt by session.resendAt.collectAsStateWithLifecycle()
            fun remaining() = ((resendAt - android.os.SystemClock.elapsedRealtime() + 999) / 1000).coerceAtLeast(0)
            var wait by remember(resendAt) { mutableLongStateOf(remaining()) }
            LaunchedEffect(resendAt) {
                while (wait > 0) {
                    kotlinx.coroutines.delay(1000)
                    wait = remaining()
                }
            }
            OutlinedTextField(email, { email = it.take(254) }, Modifier.fillMaxWidth(), enabled = !busy,
                label = { Text("邮箱") }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email))
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(pin, { pin = it.filter { c -> c in '0'..'9' }.take(6) }, Modifier.weight(1f),
                    enabled = !busy, label = { Text("邮箱验证码") }, singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
                TextButton({ session.sendEmail(code, email) },
                    enabled = !busy && validCode && '@' in email && wait == 0L) {
                    Text(if (wait > 0) "$wait 秒后重发" else "获取验证码")
                }
            }
        }
        if (password.isNotEmpty() && !validPassword) Text("密码需要 6–128 个字符。", color = MaterialTheme.colorScheme.error)
        if (repeat.isNotEmpty() && repeat != password) Text("两次密码不一致。", color = MaterialTheme.colorScheme.error)
        if (code.isNotBlank() && !validCode) Text(if (reset) "请填写恢复码。" else "请填写邀请码。", color = MaterialTheme.colorScheme.error)
    }
    Toggle("保持登录", stay, !busy) { stay = it }
    Button({
        if (mode == 1 && policy == null) {
            session.registrationPolicy()
        } else {
            session.connect(user, password, code.trim().takeUnless { login }, stay, email, pin)
            password = ""; repeat = ""
        }
    }, Modifier.fillMaxWidth(), enabled = !busy && user.isNotBlank() && password.isNotBlank() &&
        (!needsEmail || '@' in email && pin.length == 6) && (login || validPassword && validCode && password == repeat)) {
        Text(listOf("登录", "创建账号", "重置密码")[mode])
    }
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
        listOf("返回登录", "注册", "忘记密码").forEachIndexed { index, label ->
            if (index != mode) TextButton({
                if (index == 1) session.registrationPolicy()
                if (index != 0 && '@' in user) user = ""
                mode = index
            }, enabled = !busy) { Text(label) }
        }
    }
}

@Composable
private fun DeleteAccount(session: CloudSession, state: CloudView) {
    var confirm by remember(state.account) { mutableStateOf(false) }
    if (!confirm) {
        TextButton({ confirm = true }, enabled = !state.busy) { Text("删除账号", color = MaterialTheme.colorScheme.error) }
    } else {
        var password by remember { mutableStateOf("") }
        HorizontalDivider()
        Text("将永久删除此账号、云端学习档案和历史版本，所有设备将退出。本机学习记录会保留。")
        PasswordInput(password, "当前登录密码", !state.busy) { password = it }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            TextButton({ confirm = false }) { Text("取消") }
            OutlinedButton({ session.deleteAccount(password); confirm = false },
                enabled = !state.busy && password.isNotBlank()) { Text("确认删除账号") }
        }
    }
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
    val enabled = !state.busy
    fun sync(version: Long? = null) {
        session.sync(secret, repeated, version)
        secret = ""; repeated = ""
    }
    Text(state.account, style = MaterialTheme.typography.bodySmall)
    val managed = state.mode == "account"
    if (!state.unlocked && !managed && !state.resolving) {
        PasswordInput(secret, if (state.mode == "passphrase") "原同步口令" else "同步口令", enabled) { secret = it }
        if (state.mode.isEmpty()) PasswordInput(repeated, "首次创建请再次输入", enabled) { repeated = it }
        Button({ sync() }, Modifier.fillMaxWidth(), enabled = enabled && secret.isNotBlank()) { Text("解锁") }
    }
    var options by remember(state.account) { mutableStateOf(false) }
    TextButton({ options = !options }, enabled = enabled) { Text(if (options) "收起设置" else "同步与账号设置") }
    if (!options) return
    if (!managed && !state.resolving && state.stays) Toggle("用设备密钥记住同步口令", state.remember, enabled) {
        session.settings(it, state.automatic, state.background)
    }
    if (state.otherOwner) Text("开启后，本机记录将合并到当前账号。")
    Toggle("自动同步", state.automatic, enabled && state.unlocked) {
        session.settings(state.remember, it, state.background)
    }
    if ((state.remember || managed && state.stays) && state.automatic) Toggle("联网后允许后台续传", state.background, enabled) {
        session.settings(state.remember, state.automatic, it)
    }
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedButton(session::history, enabled = enabled) { Text("历史版本") }
        OutlinedButton(session::devices, enabled = enabled) { Text("登录设备") }
    }
    if (state.logins.isNotEmpty()) LoginDeviceList(state.logins, enabled, session::revoke)
    state.items.forEach { item ->
        TextButton({ sync(item.version) }, enabled = enabled) { Text(item.title) }
    }
    DeleteAccount(session, state)
}

@Composable
internal fun LoginDeviceList(logins: List<LoginDevice>, enabled: Boolean, revoke: (LoginDevice) -> Unit) {
    val format = remember { DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm").withZone(ZoneId.systemDefault()) }
    var selected by remember(logins) { mutableStateOf<LoginDevice?>(null) }
    logins.forEach { login ->
        HorizontalDivider()
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(login.caption, style = MaterialTheme.typography.titleSmall)
                Text("最近活动 " + format.format(Instant.ofEpochSecond(login.seen)),
                    color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
            }
            if (!login.current) TextButton({ selected = login }, enabled = enabled,
                modifier = Modifier.semantics { contentDescription = "退出 " + login.caption }) { Text("退出") }
        }
    }
    selected?.let { target ->
        AlertDialog(onDismissRequest = { selected = null }, title = { Text("让这台设备退出登录？") },
            text = { Text(target.caption + " 需要重新登录才能继续同步。本机和云端的学习记录都会保留。") },
            confirmButton = { Button({ selected = null; revoke(target) }, enabled = enabled) { Text("退出该设备") } },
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
            text = {
                val note = if (prompt.managed) "\n档案由服务器管理密钥，登录后即可同步。" else ""
                Text(prompt.summary.description + note, Modifier.verticalScroll(rememberScrollState()))
            },
            confirmButton = { Button({ prompt.answer.complete(true) }) { Text(if (prompt.restore) "备份并恢复" else "确认合并") } },
            dismissButton = { TextButton(prompt::cancel) { Text("取消") } })
        is CloudPrompt.Save -> AlertDialog(onDismissRequest = prompt::cancel, title = { Text("保存当前加密档案") },
            text = { Text("选择备份位置，写入成功后才会恢复所选记录。") },
            confirmButton = { Button({
                save.launch(if (prompt.managed) "verba-before-account-recovery.json" else "verba-before-recovery.json")
            }) { Text("选择位置") } },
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
