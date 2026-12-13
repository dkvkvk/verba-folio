"""Native, post-submission video guide. All navigation is through the system browser."""
import time

from PySide6.QtCore import Qt, QUrl
from PySide6.QtGui import QDesktopServices
from PySide6.QtWidgets import QComboBox, QDialog, QLineEdit, QVBoxLayout

from cloud_sync import loaded_web_records, merge_web_records, web_records_path
from runtime import write_json
from ui import button, label, toolbar
from video_guides import load_index, merge_links, parse_video, resolve, scopes, search_url, video_url


def video_button(parent, window, item):
    return button("B 站视频讲解", lambda: VideoDialog(parent, window, item()).exec(), "Quiet")


class VideoDialog(QDialog):
    def __init__(self, parent, window, item):
        super().__init__(parent)
        self.window, self.item = window, item
        self.setWindowTitle("B 站视频讲解")
        self.setMinimumWidth(430)
        layout = QVBoxLayout(self)
        self.summary = label("")
        self.summary.setTextFormat(Qt.TextFormat.PlainText)
        self.summary.setWordWrap(True)
        layout.addWidget(self.summary)
        self.watch = button("在 B 站打开", lambda: self.open_link(video_url(self.hit[2])), "Primary")
        layout.addLayout(toolbar(self.watch, button("去 B 站搜索", lambda: self.open_link(search_url(item))), None))
        layout.addWidget(label("管理绑定", "Heading"))
        self.scope = QComboBox()
        for key, name in scopes(item):
            self.scope.addItem(name, key)
        layout.addWidget(self.scope)
        self.input = QLineEdit()
        self.input.setMaxLength(4096)
        self.input.setPlaceholderText("粘贴 BV 号或完整链接，可含 ?p=2&t=1m30s")
        layout.addWidget(self.input)
        self.message = label("", "Muted")
        self.message.setWordWrap(True)
        layout.addWidget(self.message)
        self.remove = button("删除绑定", lambda: self.save(True), "Quiet")
        layout.addLayout(toolbar(button("保存绑定", self.save), self.remove, None, button("关闭", self.accept)))
        self.refresh()
        if self.hit and self.hit[0] in self.personal:
            self.scope.setCurrentIndex(self.scope.findData(self.hit[0]))
            self.select()
        self.scope.currentIndexChanged.connect(self.select)

    def open_link(self, url):
        if not QDesktopServices.openUrl(QUrl(url)):
            self.message.setText("无法打开，请检查默认浏览器设置。")

    def refresh(self):
        rows = loaded_web_records(self.window)["videoLinks"]
        self.personal = {r["key"]: r for r in rows if not r["deleted"]}
        self.hit = resolve(self.item, rows, load_index())
        self.watch.setVisible(bool(self.hit))
        text = "暂无指定讲解，可尝试搜索或绑定视频。"
        if self.hit:
            _, name, v = self.hit
            text = " / ".join(filter(None, [name, v.get("title") or v["bvid"], v.get("uploader"),
                                            f"P{v['p']} · {v['t']} 秒"]))
        self.summary.setText(text)
        self.select()

    def select(self):
        prior = self.personal.get(self.scope.currentData())
        self.input.setText(video_url(prior) if prior else "")
        self.remove.setEnabled(bool(prior))
        self.message.clear()

    def save(self, deleted=False):
        key = self.scope.currentData()
        records = loaded_web_records(self.window)
        prior = next((r for r in records["videoLinks"] if r["key"] == key), {})
        try:
            clip = {} if deleted else parse_video(self.input.text())
            if not deleted and prior.get("bvid") == clip["bvid"]:
                clip.update({k: prior[k] for k in ("title", "uploader") if k in prior})
            row = {"key": key, "deleted": deleted, "updated_at": max(time.time(), prior.get("updated_at", 0) + .001), **clip}
            selected = merge_links([row], strict=True)
            write_json(web_records_path(self.window), merge_web_records(records, {"videoLinks": selected}))
            self.refresh()
            self.message.setText("已删除绑定。" if deleted else "已保存绑定。")
        except ValueError as error:
            self.message.setText(str(error))
        except OSError:
            self.message.setText("保存失败，请检查磁盘或文件权限。")
