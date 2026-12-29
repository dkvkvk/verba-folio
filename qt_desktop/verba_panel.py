"""Native Verba Cloud sign-in, device management and recovery preview."""
import os
from datetime import datetime
from pathlib import Path

from PySide6.QtCore import QSignalBlocker, Qt, Slot
from PySide6.QtWidgets import (QCheckBox, QDialog, QFileDialog, QFormLayout, QLineEdit, QListWidget,
                               QListWidgetItem, QVBoxLayout)

from runtime import write_json
from ui import SegmentedOptions, box, button, choose, label, scroll_body, toolbar
from verba_cloud import VerbaClient
from verba_merge import LABELS

DEFAULT_SERVICE = "https://red2blue.xyz"
DEFAULT_DEVICE = "Windows 桌面"


def field(placeholder="", *, secret=False):
    edit = QLineEdit()
    edit.setPlaceholderText(placeholder)
    if secret:
        edit.setEchoMode(QLineEdit.EchoMode.Password)
    return edit


def when(ts):
    return datetime.fromtimestamp(ts).strftime("%Y-%m-%d %H:%M")


class CloudPanel(QDialog):
    def __init__(self, window):
        super().__init__(window)
        self.control = c = window.verba
        self.resize(590, 568)
        layout = QVBoxLayout(self)
        scroll, body = scroll_body()
        body.setContentsMargins(14, 12, 14, 12)
        body.setSpacing(10)
        layout.addWidget(scroll)
        body.addWidget(label("Verba 云同步", "Heading"))
        self.login, login = box("Flat", 0, 8)
        body.addWidget(self.login)
        self.mode = SegmentedOptions([("账号登录", 0), ("注册 / 重设", 1), ("设备配对", 2)])
        login.addWidget(self.mode)
        self.hint = label("", "Muted")
        login.addWidget(self.hint)
        self.target = label("")
        login.addWidget(self.target)
        self.form = form = QFormLayout()
        form.setRowWrapPolicy(QFormLayout.RowWrapPolicy.WrapLongRows)
        self.url = field("HTTPS 服务地址或本机回环地址")
        self.url.setText(DEFAULT_SERVICE)
        self.name = field()
        self.name.setText(DEFAULT_DEVICE)
        self.name.setMaxLength(48)
        self.username = field("3–32 个字，支持中文")
        self.username.setMaxLength(32)
        self.password = field("15–128 个字符", secret=True)
        self.again = field(secret=True)
        self.code = field(secret=True)
        for text, edit in (("用户名", self.username), ("登录密码", self.password), ("确认登录密码", self.again),
                           ("邀请或恢复码", self.code)):
            form.addRow(text, edit)
            edit.setAccessibleName(text)
        login.addLayout(form)
        self.stay = QCheckBox("保持登录（公用设备请取消）")
        self.stay.setChecked(os.name == "nt")
        self.stay.setEnabled(os.name == "nt")
        login.addWidget(self.stay)
        self.submit = button("登录", self.join, "Primary")
        self.advanced = button("高级设置", style="Quiet")
        self.advanced.setCheckable(True)
        login.addLayout(toolbar(self.submit, None, self.advanced))
        self.options, options = box("Flat", 0, 8)
        options.addWidget(label("仅自建服务需要更改地址。更改地址会清空密码和验证码。", "Muted"))
        custom = QFormLayout()
        custom.setRowWrapPolicy(QFormLayout.RowWrapPolicy.WrapLongRows)
        custom.addRow("服务地址", self.url)
        custom.addRow("设备名称", self.name)
        options.addLayout(custom)
        self.reset_button = button("恢复默认设置", self.reset_service, "Quiet")
        options.addLayout(toolbar(self.reset_button, None))
        login.addWidget(self.options)
        self.options.hide()
        self.advanced.toggled.connect(self.show_options)
        self.url.textChanged.connect(self.service_changed)
        self.name.textChanged.connect(self.login_ready)
        for edit in (self.username, self.password, self.again, self.code):
            edit.textChanged.connect(self.login_ready)
        self.username.returnPressed.connect(self.password.setFocus)
        self.password.returnPressed.connect(lambda: self.submit.click() if self.mode.currentData() == 0 else self.again.setFocus())
        self.again.returnPressed.connect(self.code.setFocus)
        self.code.returnPressed.connect(self.submit.click)
        self.service_changed()
        self.mode.currentIndexChanged.connect(self.mode_changed)
        self.mode_changed()
        self.complete = button("原设备已批准，完成配对", self.finish_pair, "Primary")
        body.addWidget(self.complete)
        self.account = label("")
        body.addWidget(self.account)
        self.connected, inside = box("Flat", 0, 9)
        body.addWidget(self.connected)
        inputs = QFormLayout()
        self.secret = field(secret=True)
        self.repeat = field("仅首次创建空档案时填写", secret=True)
        inputs.addRow("同步口令", self.secret)
        inputs.addRow("重复口令", self.repeat)
        inside.addLayout(inputs)
        self.remember = QCheckBox("用此 Windows 用户保护并记住同步口令")
        self.auto = QCheckBox("自动同步（先确认一次合并）")
        self.remember.toggled.connect(self.settings)
        self.auto.toggled.connect(self.settings)
        inside.addWidget(self.remember)
        inside.addWidget(self.auto)
        self.sync_button = button("预览并同步", lambda: c.sync(self), "Primary")
        inside.addLayout(toolbar(self.sync_button, button("历史版本", self.history), None))
        inside.addLayout(toolbar(button("生成配对码", self.pair), button("设备与申请", self.devices), None))
        self.listing = QListWidget()
        self.listing.setMinimumHeight(102)
        self.listing.setWordWrap(True)
        self.listing.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        self.listing.hide()
        inside.addWidget(self.listing)
        self.action = button("处理所选项", self.selection)
        self.action.hide()
        inside.addWidget(self.action)
        body.addStretch(1)
        self.status = label("", "Muted")
        layout.addWidget(self.status)
        self.logout = button("退出本机", self.leave, "Quiet")
        layout.addLayout(toolbar(self.logout, None, button("关闭", self.reject)))
        self.finished.connect(lambda _: c.cancel(self))
        c.changed.connect(self.render)
        self.render()
        if not c.linked:
            self.username.setFocus()

    def show_options(self, opened):
        self.options.setVisible(opened)
        self.advanced.setText("收起高级设置" if opened else "高级设置")

    def reset_service(self):
        self.url.setText(DEFAULT_SERVICE)
        self.name.setText(DEFAULT_DEVICE)

    def service_changed(self):
        for edit in (self.password, self.again, self.code):
            edit.clear()
        address = self.url.text().strip()
        self.target.setVisible(address != DEFAULT_SERVICE)
        self.target.setText("自定义服务 · " + (address or "未填写地址"))
        self.login_ready()

    def login_ready(self):
        mode = self.mode.currentData()
        ready = bool(self.url.text().strip() and self.name.text().strip())
        self.advanced.setEnabled(ready or not self.advanced.isChecked())
        self.submit.setEnabled(ready and (mode == 2 or bool(self.username.text().strip() and self.password.text()))
                               and (mode == 0 or bool(self.code.text().strip())))

    def mode_changed(self):
        mode = self.mode.currentData()
        self.hint.setText(["首次确认合并后，学习进度会自动加密保存。",
                           "新账号使用邀请码，重设密码使用恢复码。登录密码和同步口令请分开设置。",
                           "在已登录的设备上生成配对码，或使用邀请码连接。"][mode])
        self.password.setPlaceholderText("15–128 个字符" if mode == 1 else "输入登录密码")
        self.form.setRowVisible(self.username, mode != 2)
        self.form.setRowVisible(self.password, mode != 2)
        self.form.setRowVisible(self.again, mode == 1)
        self.form.setRowVisible(self.code, mode != 0)
        self.code.setAccessibleName("邀请或恢复码" if mode == 1 else "配对 / 邀请 / 恢复码")
        self.form.labelForField(self.code).setText(self.code.accessibleName())
        self.submit.setText(["登录", "注册或重设密码", "连接设备"][mode])
        for edit in (self.password, self.again, self.code):
            edit.clear()
        self.login_ready()

    @Slot()
    def render(self):
        c = self.control
        linked = c.linked
        waiting = bool(c.client and c.client.ticket)
        self.setWindowTitle("我的账号与云同步" if linked else "设备配对" if waiting else "登录与注册")
        self.login.setVisible(not linked and not waiting)
        self.complete.setVisible(waiting)
        self.connected.setVisible(linked)
        self.account.setVisible(linked)
        self.logout.setVisible(linked or waiting)
        self.logout.setText("退出本机" if linked else "取消配对")
        self.status.setText(c.message)
        for widget in (self.login, self.connected, self.complete, self.logout):
            widget.setEnabled(not c.job)
        if linked:
            service = c.client.base.removesuffix("/v1")
            self.account.setText(("已登录" if service == DEFAULT_SERVICE else service) + "  ·  档案 " + c.client.grant["archive"][:8])
        self.secret.setPlaceholderText("本次已解锁" if c.secret else "仅在本机加解密")
        with QSignalBlocker(self.auto), QSignalBlocker(self.remember):
            self.auto.setChecked(c.automatic)
            self.remember.setChecked(c.remember)
        self.auto.setEnabled(bool(c.secret))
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
            c.save()
            c.message = "已保存同步偏好。" if c.stay else "仅本次使用，关闭应用后需重新登录。"
        except OSError:
            c.automatic, c.remember = old
            c.message = "Windows 未能保护授权，设置未生效。"
        self.render()

    def join(self):
        c = self.control
        mode = self.mode.currentData()
        user, password = self.username.text().strip(), self.password.text()
        name, code = self.name.text().strip(), self.code.text().strip()
        if mode == 1 and password != self.again.text():
            self.status.setText("两次登录密码不一致。")
            return
        if code.startswith("recover-") and not choose(self, "将撤销旧设备和旧密码。重设登录密码请使用注册入口和原用户名。仍需原同步口令才能解密。", "使用恢复码"):
            return
        try:
            client = VerbaClient(self.url.text())
        except ValueError:
            self.advanced.setChecked(True)
            self.status.setText("请填写 HTTPS 地址，本机调试可用 http://127.0.0.1:8787。")
            return
        self.password.clear()
        self.again.clear()

        def success(recovery):
            c.client = client
            c.stay = self.stay.isChecked()
            self.username.clear()
            self.code.clear()
            c.message = "请先在原设备「设备与申请」中批准，再点完成配对。" if client.ticket else "输入同步口令预览合并。"
            if recovery:
                self.show_code("单独保存恢复码，仅显示一次。找回设备权限仍需原同步口令。", recovery)
            if c.linked:
                c.save()

        c.perform(client, lambda _: client.join(code, name) if mode == 2 else
                  client.account(user, password, name, code if mode == 1 else None), success, owner=self)

    def finish_pair(self):
        c = self.control
        def done(_):
            c.message = "配对完成，请输入同步口令。"
            c.save()
        c.perform(c.client, lambda _, client=c.client: client.complete(), done, owner=self)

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

    def leave(self):
        c = self.control
        for edit in (self.secret, self.repeat, self.again, self.password, self.code):
            edit.clear()
        self.listing.hide()
        self.listing.clear()
        self.action.hide()
        self.mode.setCurrentIndex(0)
        c.perform(c.client, lambda _, client=c.client: client.logout(),
                  lambda _: setattr(c, "message", "已退出，本机记录已保留。"), owner=self, logout=True)

    def pair(self):
        c = self.control
        def show(code):
            c.message = "对方输入后，在「设备与申请」中核对并批准。"
            self.show_code("有效期 5 分钟。只分享给你信任的设备。", code)
        c.perform(c.client, lambda _, client=c.client: client.pair(), show, owner=self)

    def devices(self):
        c = self.control
        def show(data):
            items = [("批准配对 · " + r["name"], "approve", r["id"]) for r in data["pending"]]
            for r in data["devices"]:
                me = r["id"] == c.client.grant["device"]
                items.append((("本机" if me else "撤销") + " · " + r["name"] + " · " + when(r["seen"]),
                              "self" if me else "revoke", r["id"]))
            self.show_items(items, "核对设备名称，再批准配对或撤销其他设备。")
        c.perform(c.client, lambda _, client=c.client: client.request("/devices"), show, owner=self)

    def history(self):
        c = self.control
        def show(data):
            items = [(f"第 {r['version']} 版 · {when(r['ts'])} · {r['size'] // 1024} KiB · {r['device'][:8]}",
                      "history", r["version"]) for r in data["versions"]]
            self.show_items(items, "选中版本可找回单条记录，恢复前会导出当前加密档案。" if items else "暂无历史版本。")
        c.perform(c.client, lambda _, client=c.client: client.request("/versions"), show, owner=self)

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
            self.action.setText("查看并找回记录" if items[0][1] == "history" else "处理所选设备")

    def selection(self):
        c = self.control
        item = self.listing.currentItem()
        if not item:
            return
        kind, key = item.data(Qt.ItemDataRole.UserRole)
        if kind == "history":
            c.sync(self, key)
            return
        if kind == "self" or not choose(self, "请核对设备信息。\n" + item.text(), "确认设备操作"):
            return
        def done(_):
            self.show_items([], "已批准，请在新设备完成配对。" if kind == "approve" else "已撤销设备授权。")
        action = c.client.approve if kind == "approve" else c.client.revoke
        c.perform(c.client, lambda _: action(key), done, owner=self)

    def confirm(self, counts):
        prompt = ("本机 {local} 条  ·  云端 {remote} 条  ·  合并后 {result} 条\n\n"
                  "本机新增 {added} 条，更新 {updated} 条，删除 {deleted} 条。\n"
                  "云端删除 {remote_deleted} 条。相同记录有差异的共 {conflicts} 条。\n"
                  "本机会把当前学习档案合并到此账号。请确认这些记录属于你。").format(**counts)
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
        path, _ = QFileDialog.getSaveFileName(self, "恢复前导出当前加密档案", "verba-before-recovery.json", "JSON (*.json)")
        if not path:
            return False
        write_json(Path(path), wire)
        return True
