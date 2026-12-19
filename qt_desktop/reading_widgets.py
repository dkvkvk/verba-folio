"""Native, local-only study controls shared by the review and reading surfaces."""
from pathlib import Path
from uuid import uuid4
import re
import time

from PySide6.QtCore import QEvent, QObject, Qt
from PySide6.QtGui import QColor, QTextCharFormat, QTextCursor
from PySide6.QtWidgets import (QApplication, QCheckBox, QDialog, QFileDialog, QGridLayout, QLineEdit,
                               QPlainTextEdit, QTextEdit, QVBoxLayout)

from cloud_sync import loaded_web_records, merge_web_records, web_records_path
from reading_core import CAUSES, KIND_LABEL, article, article_export, block_matches, blocks, new_cause, reading_time
from runtime import write_json
from ui import button, fit_dialog, label, reader, set_reading_document, theme_colors, toolbar
from vocab_dicts import normalize_tags


def cause_button(parent, window, uid):
    def edit():
        dialog = CauseEditor(parent, window, uid)
        dialog.exec()
        dialog.deleteLater()
    return button("错因标签", edit, "Quiet")


class CauseEditor(QDialog):
    def __init__(self, parent, window, uid):
        super().__init__(parent)
        self.app, self.uid = window, uid
        self.setWindowTitle("错因标签")
        fit_dialog(self, 490, 340)
        prior = loaded_web_records(window).get("mistakeTags", {}).get(uid, {})
        layout = QVBoxLayout(self)
        layout.setContentsMargins(18, 16, 18, 16)
        layout.setSpacing(12)
        layout.addWidget(label("错因标签 · 最多选 3 项", "Heading"))
        grid = QGridLayout()
        self.checks = {}
        for i, (key, (text, tip)) in enumerate(CAUSES.items()):
            check = self.checks[key] = QCheckBox(text)
            check.setToolTip(tip)
            check.setChecked(key in prior.get("tags", ()))
            check.toggled.connect(self.update_limit)
            grid.addWidget(check, i // 2, i % 2)
        layout.addLayout(grid)
        self.note = QLineEdit(prior.get("note", ""))
        self.note.setPlaceholderText("可选：一句话提醒自己（最多 120 字）")
        layout.addWidget(self.note)
        self.message = label("", "Muted")
        layout.addWidget(self.message)
        self.save_button = button("保存", self.save, "Primary")
        layout.addLayout(toolbar(button("清除标注", lambda: self.save(True)), None, button("取消", self.reject), self.save_button))
        self.update_limit()

    def selected(self):
        return [key for key, item in self.checks.items() if item.isChecked()]

    def update_limit(self):
        count = len(self.selected())
        self.save_button.setEnabled(0 < count <= 3)
        for check in self.checks.values():
            check.setEnabled(count < 3 or check.isChecked())

    def save(self, clear=False):
        if not clear and len(self.note.text().strip()) > 120:
            self.message.setText("备注最多 120 字。")
            return
        try:
            records = loaded_web_records(self.app)
            prior = records.get("mistakeTags", {}).get(self.uid, {})
            patch = new_cause(self.uid, [] if clear else self.selected(), self.note.text(), prior)
            write_json(web_records_path(self.app), merge_web_records(records, {"mistakeTags": patch}))
            self.accept()
        except (ValueError, OSError) as error:
            self.message.setText(str(error))


def text_cursor(editor, start, end):
    cursor = editor.textCursor()
    cursor.setPosition(start)
    cursor.setPosition(end, QTextCursor.MoveMode.KeepAnchor)
    return cursor


def text_selection(editor, start, end):
    item = QTextEdit.ExtraSelection()
    item.cursor = text_cursor(editor, start, end)
    item.format = QTextCharFormat()
    return item


def structure_selections(editor, selections):
    from practice import structure_ranges
    protected = [(s.cursor.selectionStart(), s.cursor.selectionEnd()) for s in selections]
    for start, end, kind in structure_ranges(editor.toPlainText()):
        if any(a < end and b > start for a, b in protected):
            continue
        hint = text_selection(editor, start, end)
        style = QTextCharFormat()
        style.setForeground(QColor(theme_colors()["ink_soft"]))
        if kind == "logic":
            style.setFontWeight(600)
        elif kind == "clause":
            style.setUnderlineStyle(QTextCharFormat.UnderlineStyle.DotLine)
        else:
            style.setFontItalic(True)
        hint.format = style
        selections.append(hint)


def collect(book, term, meaning, context, tag=None):
    """Update context + tags together, retaining existing SRS progress and custom gloss."""
    prior = book.items.get(term.casefold(), {})
    tags = normalize_tags([*prior.get("tags", []), *([tag] if tag else [])], strict=True)
    row = dict(term=term, meaning=meaning, contexts=[context], tags=tags, updated_at=time.time())
    book.merge([row], add_tags=True)


class BlockLayer(QObject):
    def __init__(self, editor, window, source):
        super().__init__(editor)
        self.editor, self.app, self.source = editor, window, source
        self.spans = []
        self.press = None
        editor.viewport().installEventFilter(self)

    def paint(self, selections, enabled, exam=None):
        self.spans = list(block_matches(self.editor.toPlainText(), exam)) if enabled else []
        dark = QApplication.instance().property("cetDarkTheme")
        for start, end, row in self.spans:
            hint = text_selection(self.editor, start, end)
            style = QTextCharFormat()
            style.setUnderlineStyle(QTextCharFormat.UnderlineStyle.DashUnderline)
            style.setUnderlineColor(QColor("#a2ceb7" if dark else "#427665"))
            hint.format = style
            selections.append(hint)
        self.editor.setExtraSelections(selections)

    def eventFilter(self, obj, event):
        if self.spans and event.type() in (QEvent.Type.MouseButtonPress, QEvent.Type.MouseButtonRelease):
            if event.button() != Qt.MouseButton.LeftButton:
                return False
            pos = self.editor.cursorForPosition(event.position().toPoint()).position()
            if event.type() == QEvent.Type.MouseButtonPress:
                self.press = pos
            elif pos == self.press and not self.editor.textCursor().hasSelection():
                self.press = None
                for start, end, row in self.spans:
                    if start <= pos < end:
                        self.show_card(start, end, row)
                        break
        return False

    def show_card(self, start, end, row):
        from vocabulary import selected_sentence
        _, sentence = selected_sentence(text_cursor(self.editor, start, end))
        ctx = dict(self.source(), sentence=sentence)
        tag = KIND_LABEL[row["kind"]]
        dialog = QDialog(self.editor)
        dialog.setAttribute(Qt.WidgetAttribute.WA_DeleteOnClose)
        dialog.setWindowTitle(tag)
        fit_dialog(dialog, 490, 390)
        body = QVBoxLayout(dialog)
        body.setContentsMargins(18, 16, 18, 16)
        body.setSpacing(10)
        body.addWidget(label(row["expr"], "Title"))
        body.addWidget(label("常见义  " + row["common"], "Muted"))
        body.addWidget(label("考场高频义  " + row["examMeaning"], "Heading"))
        body.addWidget(label("例句  " + row["example"]))
        preview = reader()
        preview.setPlainText(sentence)
        preview.setMaximumHeight(100)
        body.addWidget(preview)
        message = label("", "Muted")
        body.addWidget(message)

        def add():
            try:
                collect(self.app.book, row["expr"], row["examMeaning"], ctx, tag)
                message.setText("已收入生词本 · " + tag)
                save.setEnabled(False)
            except (OSError, ValueError) as error:
                message.setText(str(error))

        save = button("带原句收入生词本", add, "Primary")
        body.addLayout(toolbar(save, None, button("关闭", dialog.accept)))
        dialog.open()


class ImportArticle(QDialog):
    def __init__(self, parent, level):
        super().__init__(parent)
        self.level = level
        self.setWindowTitle("快速导入英文短文")
        self.resize(680, 560)
        layout = QVBoxLayout(self)
        self.title = QLineEdit(placeholderText="标题")
        self.category = QLineEdit(placeholderText="分类标签（可选）")
        self.body = QPlainTextEdit(placeholderText="粘贴英文正文，按换行分段，最多 40000 字符。")
        self.translation = QPlainTextEdit(placeholderText="粘贴参考译文（可选）")
        self.status = label(reading_time(""), "Muted")
        self.body.textChanged.connect(lambda: self.status.setText(reading_time(self.body.toPlainText())))
        layout.addLayout(toolbar(self.title, self.category))
        layout.addWidget(self.body, 3)
        layout.addWidget(self.translation, 1)
        layout.addLayout(toolbar(self.status, None, button("取消", self.reject), button("保存并精读", self.save, "Primary")))

    def save(self):
        try:
            self.data = article(self.title.text(), self.body.toPlainText(), self.translation.toPlainText(),
                                self.category.text(), self.level)
            self.accept()
        except ValueError as error:
            self.status.setText(str(error))


class ArticleReader(QDialog):
    """No answer key, mock timer or synthetic attempts for an article."""
    def __init__(self, window, data):
        super().__init__(window)
        self.app, self.data = window, data
        self.key = data["paper_key"]
        self.setWindowTitle("精读短文 · " + data["title"])
        self.resize(940, 700)
        body = QVBoxLayout(self)
        body.addWidget(label(data["title"], "Heading"))
        self.structure = QCheckBox("句子结构")
        self.toggle = QCheckBox("熟词僻义 / 搭配")
        translate = QCheckBox("参考译文")
        translate.setVisible(bool(data.get("translation")))
        body.addLayout(toolbar(label(" · ".join(filter(None, (data.get("category"), reading_time(data["passage"])))), "Muted"),
                               None, self.structure, self.toggle, translate))
        self.editor = reader()
        set_reading_document(self.editor, data["passage"])
        body.addWidget(self.editor, 4)
        translation = reader()
        translation.setPlainText(data.get("translation", ""))
        translation.hide()
        translate.toggled.connect(translation.setVisible)
        body.addWidget(translation, 2)
        self.layer = BlockLayer(self.editor, window, self.context)
        self.structure.toggled.connect(lambda _: self.refresh())
        self.toggle.toggled.connect(lambda _: self.refresh())
        body.addLayout(toolbar(label("标注"), *(button(name, lambda c=key: self.highlight(c), "Quiet")
                            for key, name in (("yellow", "黄"), ("green", "绿"), ("blue", "蓝"), ("", "清除"))),
                               None, button("划词查义", self.lookup), button("带原句收入生词本", self.add_word)))
        self.status = label("选中原文可标注或查义，点击虚线词块可查看考点。", "Muted")
        body.addWidget(self.status)
        body.addLayout(toolbar(button("导出短文 JSON", self.export), None, button("完成", self.accept, "Primary")))
        self.refresh()

    def context(self):
        return dict(uid=self.key + ":reader", paper_key=self.key, title=self.data["title"], section="reading1")

    def refresh(self):
        selections = []
        dark = bool(QApplication.instance().property("cetDarkTheme"))
        colors = {"yellow": "#69542c" if dark else "#f6e3aa", "green": "#275f48" if dark else "#cce7c6",
                  "blue": "#345675" if dark else "#cfe5f5"}
        for row in loaded_web_records(self.app)["highlights"]:
            if row["paper_key"] != self.key or row["deleted"] or row["end"] >= self.editor.document().characterCount():
                continue
            item = text_selection(self.editor, row["start"], row["end"])
            if item.cursor.selectedText().replace("\u2029", "\n") != row["text"]:
                continue
            style = QTextCharFormat()
            style.setBackground(QColor(colors[row["color"]]))
            item.format = style
            selections.append(item)
        if self.structure.isChecked():
            structure_selections(self.editor, selections)
        self.layer.paint(selections, self.toggle.isChecked(), self.data["level"])

    def highlight(self, color):
        cursor = self.editor.textCursor()
        start, end = cursor.selectionStart(), cursor.selectionEnd()
        if not 0 < end - start <= 8000:
            self.status.setText("请选择一段原文，最多 8000 字符。")
            return
        records = loaded_web_records(self.app)
        change = []
        now = time.time()
        for row in records["highlights"]:
            if (row["paper_key"] == self.key and not row["deleted"] and row["target"] == "passage"
                    and row["start"] < end and row["end"] > start):
                change.append(dict(row, deleted=True, updated_at=max(now, row["updated_at"] + .001)))
        if color:
            change.append(dict(id=uuid4().hex, paper_key=self.key, target="passage", start=start, end=end,
                               text=cursor.selectedText().replace("\u2029", "\n"), color=color, note="",
                               deleted=False, updated_at=now))
        try:
            write_json(web_records_path(self.app), merge_web_records(records, {"highlights": change}))
            self.refresh()
            self.status.setText("已更新标注。")
        except OSError as error:
            self.status.setText(str(error))

    def selected(self):
        from vocabulary import selected_sentence
        text, sentence = selected_sentence(self.editor.textCursor())
        if not 0 < len(text) <= 160 or not re.search("[a-zA-Z]", text) or "\n" in text:
            raise ValueError("请选择一个英文单词或短语。")
        return text, sentence

    def meaning(self, text):
        key = text.casefold()
        known = self.app.book.items.get(key, {}).get("meaning")
        if known:
            return known
        row = next((r for r in blocks() if r["expr"].casefold() == key), None)
        if row:
            return row["examMeaning"]
        from exam_kit import concordance
        return next((r["meaning"] for words in concordance().values() for r in words if r["term"].casefold() == key), "")

    def lookup(self):
        try:
            text, _ = self.selected()
            self.status.setText(f"{text} · " + (self.meaning(text) or "本地未收录，可先加入生词本再补充释义。"))
        except ValueError as error:
            self.status.setText(str(error))

    def add_word(self):
        try:
            text, sentence = self.selected()
            collect(self.app.book, text, self.meaning(text), dict(self.context(), sentence=sentence))
            self.status.setText("已将词条与原句收入生词本。")
        except (ValueError, OSError) as error:
            self.status.setText(str(error))

    def export(self):
        path, _ = QFileDialog.getSaveFileName(self, "导出短文", "reading.json", "JSON (*.json)")
        if path:
            try:
                write_json(Path(path), article_export(self.data))
                self.status.setText("已导出短文。")
            except OSError as error:
                self.status.setText(str(error))
