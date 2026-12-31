"""Native Verba account forms and encrypted sync preview."""
import os
from datetime import datetime
from pathlib import Path

from PySide6.QtCore import QSignalBlocker, Qt, QTimer, Slot
from PySide6.QtWidgets import (QCheckBox, QDialog, QFileDialog, QFormLayout, QLineEdit, QListWidget,
                               QListWidgetItem, QVBoxLayout, QWidget)

from runtime import write_json
from ui import box, button, choose, label, scroll_body, toolbar
from verba_cloud import VerbaClient
from verba_merge import LABELS

DEFAULT_SERVICE = "https://red2blue.xyz"
DEFAULT_DEVICE = "Windows 桌面"


def field(placeholder="", *, secret=False):
    edit = QLineEdit()
    edit.setPlaceholderText(placeholder)
    if secret:
        edit.setEchoMode(QLineEdit.EchoMode.Password)
        edit.container = QWidget()
        edit.toggle = button("显示", style="Quiet")
        edit.toggle.setCheckable(True)
        def reveal(visible):
            edit.setEchoMode(QLineEdit.EchoMode.Normal if visible else QLineEdit.EchoMode.Password)
            edit.toggle.setText("隐藏" if visible else "显示")
            edit.toggle.setAccessibleName(edit.toggle.text() + edit.accessibleName())
        edit.toggle.toggled.connect(reveal)
        edit.textChanged.connect(lambda text: None if text else edit.toggle.setChecked(False))
        row = toolbar(edit, edit.toggle)
        row.setContentsMargins(0, 0, 0, 0)
        row.setStretch(0, 1)
        edit.container.setLayout(row)
    return edit


def when(ts):
    return datetime.fromtimestamp(ts).strftime("%Y-%m-%d %H:%M")


class CloudPanel(QDialog):
    def __init__(self, window):
        super().__init__(window)
        self.control = c = window.verba
        self.resize(480, 420)
        self.compact = False
        self.expanded_height = self.height()
        layout = QVBoxLayout(self)
        scroll, body = scroll_body()
        body.setContentsMargins(14, 12, 14, 12)
        body.setSpacing(10)
        layout.addWidget(scroll)
        self.title = label("登录", "Heading")
        body.addWidget(self.title)
        self.login, login = box("Flat", 0, 8)
        body.addWidget(self.login)
        self.mode = 0
        self.email_required = None
        self.hint = label("", "Muted")
        login.addWidget(self.hint)
        self.form = form = QFormLayout()
        form.setRowWrapPolicy(QFormLayout.RowWrapPolicy.WrapLongRows)
        self.username = field("3–32 个字，支持中文")
        self.username.setMaxLength(32)
        self.password = field(secret=True)
        self.again = field(secret=True)
        self.code = field(secret=True)
        for text, edit in (("用户名", self.username), ("登录密码", self.password), ("确认登录密码", self.again),
                           ("邀请码", self.code)):
            form.addRow(text, edit if edit is self.username else edit.container)
            edit.setAccessibleName(text)
        self.email = field("接收注册验证码")
        self.email.setMaxLength(254)
        self.pin = field("6 位数字")
        self.pin.setMaxLength(6)
        self.email.setAccessibleName("邮箱")
        self.pin.setAccessibleName("邮箱验证码")
        self.send = button("获取验证码", self.send_email)
        self.retry = QTimer(self)
        self.retry.setSingleShot(True)
        self.retry.timeout.connect(self.login_ready)
        self.email.textChanged.connect(self.pin.clear)
        self.code.textChanged.connect(self.pin.clear)
        form.addRow("邮箱", self.email)
        form.addRow("邮箱验证码", self.pin)
        form.addRow("", self.send)
        login.addLayout(form)
        self.stay = QCheckBox("保持登录（公用设备请取消）")
        self.stay.setChecked(os.name == "nt")
        self.stay.setEnabled(os.name == "nt")
        login.addWidget(self.stay)
        self.submit = button("登录", self.join, "Primary")
        login.addWidget(self.submit)
        self.links = [button(caption, lambda n=n: self.mode_changed(n), "Quiet")
                      for n, caption in enumerate(("返回登录", "注册", "忘记密码"))]
        login.addLayout(toolbar(self.links[0], self.links[1], None, self.links[2]))
        for edit in (self.username, self.password, self.again, self.code, self.email, self.pin):
            edit.textChanged.connect(self.login_ready)
        self.username.returnPressed.connect(self.password.setFocus)
        self.password.returnPressed.connect(lambda: self.submit.click() if self.mode == 0 else self.again.setFocus())
        self.again.returnPressed.connect(self.code.setFocus)
        self.code.returnPressed.connect(lambda: self.email.setFocus() if self.mode == 1 and self.email_required else self.submit.click())
        self.email.returnPressed.connect(self.send.click)
        self.pin.returnPressed.connect(self.submit.click)
        self.mode_changed(0)
        self.sync_toggle = button("学习同步", style="Quiet")
        self.sync_toggle.setCheckable(True)
        self.sync_toggle.toggled.connect(self.render)
        self.account = label("")
        body.addWidget(self.account)
        self.connected, inside = box("Flat", 0, 9)
        body.addWidget(self.connected)
        body.addWidget(self.sync_toggle)
        self.options, options = box("Flat", 0, 8)
        body.addWidget(self.options)
        self.inputs = inputs = QFormLayout()
        self.secret = field(secret=True)
        self.repeat = field("仅首次创建空档案时填写", secret=True)
        for caption, edit in (("同步口令", self.secret), ("重复口令", self.repeat)):
            inputs.addRow(caption, edit.container)
            edit.setAccessibleName(caption)
            edit.toggle.setAccessibleName("显示" + caption)
        inside.addLayout(inputs)
        self.remember = QCheckBox("用此 Windows 用户保护并记住同步口令")
        self.auto = QCheckBox("自动同步")
        self.remember.toggled.connect(self.settings)
        self.auto.toggled.connect(self.settings)
        options.addWidget(self.remember)
        options.addWidget(self.auto)
        self.sync_button = button("解锁", lambda: c.sync(self), "Primary")
        inside.addWidget(self.sync_button)
        self.device_button = button("登录设备", self.devices)
        options.addLayout(toolbar(button("历史版本", self.history), self.device_button, None))
        self.listing = QListWidget()
        self.listing.setMinimumHeight(102)
        self.listing.setWordWrap(True)
        self.listing.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        self.listing.hide()
        options.addWidget(self.listing)
        self.action = button("处理所选项", self.selection)
        self.action.hide()
        self.listing.currentItemChanged.connect(self.selection_changed)
        options.addWidget(self.action)
        body.addStretch(1)
        self.status = label("", "Muted")
        layout.addWidget(self.status)
        self.logout = button("退出登录", self.leave, "Quiet")
        self.remove = button("删除账号", self.delete_account, "Quiet")
        layout.addLayout(toolbar(self.logout, self.remove, None, button("关闭", self.reject)))
        self.finished.connect(lambda _: c.cancel(self))
        c.changed.connect(self.render)
        self.render()
        if not c.linked:
            self.username.setFocus()

    def login_ready(self):
        mode = self.mode
        ready = bool(self.username.text().strip() and self.password.text())
        mail = mode == 1 and self.email_required is True
        for widget in (self.email, self.pin, self.send):
            self.form.setRowVisible(widget, mail)
        can_send = "@" in self.email.text() and self.code.text().strip().startswith("invite-")
        self.send.setEnabled(can_send and not self.retry.isActive())
        self.send.setText("请稍后重发" if self.retry.isActive() else "获取验证码")
        if mail:
            ready = ready and can_send and len(self.pin.text()) == 6 and self.pin.text().isdigit()
        self.submit.setEnabled(ready and (mode == 0 or bool(self.code.text().strip() and self.again.text())))

    def send_email(self):
        client = VerbaClient(DEFAULT_SERVICE)
        invite, address = self.code.text().strip(), self.email.text().strip()

        def sent(_):
            self.pin.clear()
            self.retry.start(60000)
            self.login_ready()
            self.control.message = "验证码已发送，5 分钟内有效。请留意垃圾邮件。"

        self.control.perform(client, lambda _: client.email_code(invite, address), sent, owner=self)

    def load_policy(self):
        client = VerbaClient(DEFAULT_SERVICE)

        def loaded(required):
            self.email_required = required
            self.control.message = ""
            self.login_ready()

        self.control.perform(client, lambda _: client.email_required(), loaded, owner=self)

    def mode_changed(self, mode):
        self.mode = mode
        self.email.clear()
        self.pin.clear()
        self.username.setMaxLength(32 if mode else 254)
        self.username.setPlaceholderText("3–32 个字，支持中文" if mode else "用户名或邮箱")
        self.form.labelForField(self.username).setText("用户名" if mode else "用户名或邮箱")
        for index, link in enumerate(self.links):
            link.setVisible(index != mode)
        self.title.setText(["登录", "注册", "忘记密码"][mode])
        self.hint.setVisible(mode != 0)
        self.hint.setText("输入原用户名和上次保存的恢复码。重置后其他设备需重新登录。" if mode == 2 else
                          "注册后请保存恢复码，忘记密码时需要用到。")
        self.password.setPlaceholderText("6–128 个字符" if mode else "输入登录密码")
        self.form.setRowVisible(self.again.container, mode != 0)
        self.form.setRowVisible(self.code.container, mode != 0)
        for edit, caption in ((self.password, "新密码" if mode == 2 else "登录密码"),
                              (self.again, "确认新密码" if mode == 2 else "确认登录密码"),
                              (self.code, "恢复码" if mode == 2 else "邀请码")):
            edit.setAccessibleName(caption)
            self.form.labelForField(edit.container).setText(caption)
            edit.toggle.setChecked(False)
            edit.toggle.setAccessibleName("显示" + caption)
            edit.clear()
        self.submit.setText(["登录", "创建账号", "重置密码"][mode])
        if hasattr(self, "status"):
            self.status.clear()
        self.login_ready()
        if mode == 1 and self.email_required is None:
            self.load_policy()

    @Slot()
    def render(self):
        c = self.control
        linked = c.linked
        self.setWindowTitle("我的账号" if linked else "登录与注册")
        self.title.setText("我的账号" if linked else ["登录", "注册", "忘记密码"][self.mode])
        self.login.setVisible(not linked)
        modern = linked and bool(c.client.mode)
        self.sync_toggle.setVisible(linked)
        self.sync_toggle.setText("收起设置" if self.sync_toggle.isChecked() else "同步与账号设置")
        unlock = linked and not (c.managed or c.secret or c.client.resolving_mode)
        self.connected.setVisible(unlock)
        self.options.setVisible(linked and self.sync_toggle.isChecked())
        compact = linked and (c.managed or bool(c.secret)) and not self.sync_toggle.isChecked()
        if compact != self.compact:
            if compact:
                self.expanded_height = self.height()
            self.resize(self.width(), min(self.expanded_height, 260) if compact else self.expanded_height)
            self.compact = compact
        self.inputs.setRowVisible(self.secret.container, unlock)
        self.inputs.setRowVisible(self.repeat.container, unlock and not modern)
        self.remember.setVisible(linked and not c.managed and not c.client.resolving_mode)
        self.sync_button.setVisible(unlock)
        self.auto.setText("自动同步（开启会合并本机另一账号的记录）" if c.other_owner else "自动同步")
        self.account.setVisible(linked)
        self.logout.setVisible(linked)
        self.remove.setVisible(linked and self.sync_toggle.isChecked())
        if not linked and self.listing.count():
            self.listing.clear()
            self.listing.hide()
            self.action.hide()
        self.status.setText(c.message)
        for widget in (self.login, self.connected, self.options, self.sync_toggle, self.logout, self.remove):
            widget.setEnabled(not c.job)
        if linked:
            service = c.client.base.removesuffix("/v1")
            name = c.client.grant.get("username", "")
            self.account.setText(" · ".join(filter(None, [name, "已登录" if service == DEFAULT_SERVICE else service])))
        self.secret.setPlaceholderText("输入以前设置的同步口令" if modern else "仅在本机加解密")
        with QSignalBlocker(self.auto), QSignalBlocker(self.remember):
            self.auto.setChecked(c.automatic)
            self.remember.setChecked(c.remember)
        self.auto.setEnabled(bool(c.managed or c.secret))
        self.remember.setEnabled(os.name == "nt" and c.stay)

    def settings(self):
        c = self.control
        if self.auto.isChecked() and c.window.prefs.get("auto_sync"):
            c.message = "请先关闭其他渠道的自动同步。"
            self.render()
            return
        old = c.automatic, c.remember
        c.automatic, c.remember = self.auto.isChecked(), self.remember.isChecked()
        try:
            if c.automatic and not old[0]:
                c.claim_local()
                c.dirty = True
            c.save()
            c.message = "已保存同步偏好。" if c.stay else "仅本次使用，关闭应用后需重新登录。"
        except OSError:
            c.automatic, c.remember = old
            c.message = "Windows 未能保护授权，设置未生效。"
        self.render()

    def join(self):
        c = self.control
        mode = self.mode
        user, password = self.username.text().strip(), self.password.text()
        code = self.code.text().strip()
        if mode and password != self.again.text():
            self.status.setText("两次密码不一致。")
            return
        if mode and (not password.strip() or not 6 <= len(password) <= 128):
            self.status.setText("密码需要 6–128 个字符。")
            return
        if mode and not code.startswith("invite-" if mode == 1 else "recover-"):
            self.status.setText("请填写有效的邀请码。" if mode == 1 else "请填写有效的恢复码。")
            return
        if mode == 1 and self.email_required is None:
            self.load_policy()
            return
        email = self.email.text().strip() if mode == 1 and self.email_required else None
        pin = self.pin.text() if email else None
        client = VerbaClient(DEFAULT_SERVICE)
        self.password.clear()
        self.again.clear()

        def success(recovery):
            c.client = client
            c.stay = self.stay.isChecked()
            self.username.clear()
            self.code.clear()
            self.email.clear()
            self.pin.clear()
            c.activate()
            if recovery:
                self.show_code("请保存恢复码，仅显示一次。忘记密码时需要用到，旧恢复码失效。", recovery)
            if c.linked:
                c.save()

        c.perform(client, lambda _: client.account(user, password, DEFAULT_DEVICE, code if mode else None, email, pin),
                  success, owner=self)

    def show_code(self, message, code):
        dlg = QDialog(self)
        dlg.setWindowTitle("Verba 云同步")
        layout = QVBoxLayout(dlg)
        layout.addWidget(label(message))
        value = field()
        value.setReadOnly(True)
        value.setText(code)
        value.selectAll()
        layout.addWidget(value)
        layout.addWidget(button("已妥善保存", dlg.accept, "Primary"))
        dlg.resize(500, 168)
        dlg.exec()
        dlg.deleteLater()

    def clear_fields(self):
        self.sync_toggle.setChecked(False)
        for edit in (self.secret, self.repeat, self.again, self.password, self.code):
            edit.clear()
        self.listing.hide()
        self.listing.clear()
        self.action.hide()
        self.mode_changed(0)

    def leave(self):
        c = self.control
        self.clear_fields()
        c.perform(c.client, lambda _, client=c.client: client.logout(),
                  lambda _: setattr(c, "message", "已退出，本机记录已保留。"), owner=self, logout=True)

    def current_password(self):
        dialog = QDialog(self)
        dialog.setWindowTitle("删除账号")
        layout = QVBoxLayout(dialog)
        edit = field(secret=True)
        edit.setAccessibleName("当前登录密码")
        edit.toggle.setAccessibleName("显示当前登录密码")
        layout.addWidget(label("请输入当前登录密码"))
        layout.addWidget(edit.container)
        layout.addLayout(toolbar(None, button("取消", dialog.reject), button("继续", dialog.accept, "Primary")))
        edit.returnPressed.connect(dialog.accept)
        edit.setFocus()
        accepted = dialog.exec() == QDialog.DialogCode.Accepted
        password = edit.text() if accepted else ""
        edit.clear()
        dialog.deleteLater()
        return password, accepted

    def delete_account(self):
        c = self.control
        client = c.client
        if not c.linked or c.job:
            return
        password, ok = self.current_password()
        if not ok or not password or not choose(self, "永久删除此账号、云端学习档案和历史版本？所有设备将退出，本机学习记录会保留。",
                                                 "确认删除账号"):
            return
        if c.client is not client or c.job:
            return

        def done(_):
            c.reset()
            self.clear_fields()
            c.message = "账号已删除，本机学习记录已保留。"

        c.perform(client, lambda _: client.delete_account(password), done, owner=self)

    def history(self):
        c = self.control
        def show(data):
            items = [(f"第 {r['version']} 版 · {when(r['ts'])} · {r['size'] // 1024} KiB",
                      "history", r["version"]) for r in data["versions"]]
            self.show_items(items, "选中版本可找回单条记录，恢复前会导出当前加密档案。" if items else "暂无历史版本。")
        c.perform(c.client, lambda _, client=c.client: client.request("/versions"), show, owner=self)

    def devices(self):
        c = self.control
        client = c.client
        def show(rows):
            items = []
            for row in rows:
                uid = row["id"]
                current = uid == client.grant["device"]
                name = row["name"] + (" · 当前设备" if current else " · " + uid[-6:])
                items.append((name + "\n最近活动 " + when(row["seen"]), "current" if current else "device", uid))
            self.show_items(items, "选中其他设备可让它退出登录。各设备的本机学习记录都会保留。")
        c.perform(client, lambda _: client.devices(), show, owner=self)

    def show_items(self, items, text):
        self.control.message = text
        self.listing.clear()
        for caption, kind, key in items:
            item = QListWidgetItem(caption)
            item.setData(Qt.ItemDataRole.UserRole, (kind, key))
            self.listing.addItem(item)
        self.listing.setVisible(bool(items))
        self.action.setVisible(bool(items))
        if items:
            self.listing.setCurrentRow(0)
            self.action.setVisible(items[0][1] == "history" or len(items) > 1)
            self.action.setText("查看并找回记录" if items[0][1] == "history" else "退出所选设备")

    def selection_changed(self, item, _previous):
        self.action.setEnabled(bool(item) and item.data(Qt.ItemDataRole.UserRole)[0] != "current")

    def selection(self):
        c = self.control
        item = self.listing.currentItem()
        if not item:
            return
        kind, key = item.data(Qt.ItemDataRole.UserRole)
        if kind == "history":
            c.sync(self, key)
        elif kind == "device" and c.linked and key != c.client.grant["device"]:
            client = c.client
            if not choose(self, f"设备编号尾号 {key[-6:]} 将退出登录，需要重新登录才能同步。\n"
                          "本机和云端学习记录都会保留。", "退出所选设备？") or client is not c.client:
                return
            def removed(changed):
                self.listing.takeItem(self.listing.row(item))
                self.listing.setCurrentRow(0)
                self.action.setVisible(self.listing.count() > 1)
                c.message = f"已退出尾号 {key[-6:]} 的设备。" if changed else "该设备已退出。"
            c.perform(client, lambda _: client.revoke(key), removed, owner=self)

    def confirm(self, counts):
        prompt = ("本机 {local} 条  ·  云端 {remote} 条  ·  合并后 {result} 条\n\n"
                  "本机新增 {added} 条，更新 {updated} 条，删除 {deleted} 条。\n"
                  "云端删除 {remote_deleted} 条。相同记录有差异的共 {conflicts} 条。\n"
                  "本机会把当前学习档案合并到此账号。请确认这些记录属于你。").format(**counts)
        if self.control.managed:
            prompt += "\n档案由服务器管理密钥，登录后即可同步。"
        return choose(self, prompt, "Verba 云同步预览")

    def select_record(self, choices):
        if not choices:
            raise ValueError("这一版没有可单独找回的差异记录。")
        dialog = QDialog(self)
        dialog.setWindowTitle("找回一条记录")
        dialog.resize(500, 390)
        layout = QVBoxLayout(dialog)
        search = field("输入关键词筛选")
        layout.addWidget(search)
        items = QListWidget()
        items.setWordWrap(True)
        items.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        layout.addWidget(items)
        for group, key, row in choices:
            caption = " · ".join(str(row[k]) for k in ("term", "meaning", "paper_key", "uid", "draft", "note", "text", "id", "key") if row.get(k))
            items.addItem(LABELS[group] + " · " + caption[:220])
        def filter_rows(text):
            items.clearSelection()
            items.setCurrentRow(-1)
            for i in range(items.count()):
                entry = items.item(i)
                entry.setHidden(text.lower() not in entry.text().lower())
        search.textChanged.connect(filter_rows)
        layout.addLayout(toolbar(button("取消", dialog.reject), None, button("预览恢复", dialog.accept, "Primary")))
        accepted = dialog.exec()
        index = items.currentRow()
        dialog.deleteLater()
        return choices[index] if accepted and index >= 0 else None

    def backup(self, wire):
        name = "verba-before-account-recovery.json" if self.control.managed else "verba-before-recovery.json"
        path, _ = QFileDialog.getSaveFileName(self, "恢复前导出当前加密档案", name, "JSON (*.json)")
        if not path:
            return False
        write_json(Path(path), wire)
        return True
