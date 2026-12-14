"""Temporary wrong-answer paper and study calendar."""
from pathlib import Path
import time

from PySide6.QtCore import QTimer
from PySide6.QtWidgets import (QCheckBox, QDialog, QFileDialog, QGridLayout, QListWidget,
                               QListWidgetItem, QPlainTextEdit, QScrollArea, QVBoxLayout, QWidget)

from cloud_sync import loaded_web_records
from video_dialog import video_button
from reading_core import CAUSES, cause_stats
from lan import current_snapshot
from runtime import paper_title
from sprint import activity_days, save_drill, section_name, select_drill, weekly_markdown, wrong_rows
from ui import ChoiceBox, box, button, label, material_text, question_options, toolbar


def load_question(window, uid):
    try:
        row = window.api.request(f"questions/{uid}")
    except RuntimeError:
        return None
    materials = row.get("materials") or [{}]
    material = next((m for m in materials if m.get("group_key") == row.get("group_key")), materials[0])
    row["choices"] = question_options(row, material)
    row["context"] = material_text(material, row["section"], references=row["section"] == "listening")
    return row


class DrillSetup(QDialog):
    def __init__(self, window):
        super().__init__(window)
        self.window = window
        self.setWindowTitle("智能错题组卷")
        body = QVBoxLayout(self)
        body.setContentsMargins(22, 22, 22, 22)
        body.setSpacing(14)
        body.addWidget(label("智能错题组卷", "Title"))

        def picker(name, options):
            control = ChoiceBox()
            control.setAccessibleName(name)
            control.addItems(options)
            body.addLayout(toolbar(label(name), None, control))
            return control

        self.exam = picker("考试范围", ["全部", "四级", "六级", "考研"])
        body.addWidget(label("题型可多选，不勾选即全部客观题。", "Muted"))
        self.types = [QCheckBox(name) for name in ("听力", "选词填空", "段落匹配", "仔细阅读", "完形填空", "阅读新题型")]
        body.addLayout(toolbar(*self.types[:3]))
        body.addLayout(toolbar(*self.types[3:]))
        self.order = picker("抽取策略", ["高频错题优先", "久未复习优先", "仅待攻克错题"])
        self.cause = picker("错因标签", ["全部错因", *(text for text, tip in CAUSES.values())])
        self.count = picker("题量", ["5", "10", "15", "20", "全部"])
        self.limit = picker("限时", ["不限时", "10 分钟", "20 分钟"])
        self.message = label("题量不足时按可用题数开考。", "Muted")
        body.addWidget(self.message)
        body.addLayout(toolbar(button("返回", self.reject), None, button("开始小测", self.start, "Primary")))

    def start(self):
        api = self.window.api
        if not api.client:
            self.message.setText("请先下载真题库。")
            return
        native = api.request("review/wrong")["wrong"]
        sessions = api.request("backup/export")["sessions"]
        rows = wrong_rows(native, loaded_web_records(self.window), sessions)
        exam = ("", "cet4", "cet6", "kaoyan")[self.exam.currentIndex()]
        types = {control.text() for control in self.types if control.isChecked()}
        cause = ("", *CAUSES)[self.cause.currentIndex()]
        count = len(rows) if self.count.currentText() == "全部" else int(self.count.currentText())
        result = select_drill(rows, exam, types, self.order.currentText(), count,
                              lambda uid: load_question(self.window, uid), cause=cause)
        if not result:
            self.message.setText("没有符合条件的错题。请放宽筛选，或先完成一组客观题。")
            return
        self.accept()
        dialog = DrillDialog(self.window, result, self.limit.currentIndex() * 10)
        dialog.exec()
        dialog.deleteLater()


class DrillDialog(QDialog):
    def __init__(self, window, questions, minutes):
        super().__init__(window)
        self.window, self.rows = window, questions
        self.answers = {}
        self.done_grading = False
        self.index = 0
        self.times = dict.fromkeys((section_name(q["uid"]) for q in questions), 0.)
        self.setWindowTitle("智能错题组卷")
        self.resize(920, 730)
        body = QVBoxLayout(self)
        body.setContentsMargins(20, 20, 20, 20)
        self.title, self.clock = label("", "Heading"), label("", "MonoLabel")
        self.summary = label("", "RowTitle")
        body.addLayout(toolbar(self.title, None, self.clock))
        body.addWidget(self.summary)
        grid = QGridLayout()
        self.numbers = []
        for i in range(len(questions)):
            control = button(str(i + 1), lambda n=i: self.move(n))
            control.setCheckable(True)
            grid.addWidget(control, i // 10, i % 10)
            self.numbers.append(control)
        if len(questions) <= 20:
            body.addLayout(grid)
        else:
            sheet = QWidget()
            sheet.setLayout(grid)
            picker = QScrollArea()
            picker.setWidgetResizable(True)
            picker.setWidget(sheet)
            picker.setMaximumHeight(112)
            body.addWidget(picker)
        self.passage = QPlainTextEdit(readOnly=True)
        self.passage.hide()
        body.addWidget(self.passage, 2)
        self.stem = label("")
        body.addWidget(self.stem)
        self.choices = QListWidget()
        self.choices.setWordWrap(True)
        self.choices.currentRowChanged.connect(self.choose)
        body.addWidget(self.choices, 3)
        self.analysis = QPlainTextEdit(readOnly=True)
        self.analysis.hide()
        body.addWidget(self.analysis, 3)
        self.next = button("下一题", lambda: self.move(self.index + 1))
        self.submit = button("交卷", self.grade, "Primary")
        body.addLayout(toolbar(button("查看 / 收起原卷上下文", lambda: self.passage.setVisible(self.passage.isHidden())),
                               None, self.next, self.submit))
        self.since = time.monotonic()
        self.end = self.since + minutes * 60 if minutes else float("inf")
        self.timer = QTimer(self, interval=200)
        self.timer.timeout.connect(self.tick)
        self.timer.start()
        self.move(0)
        self.tick()

    def tick(self):
        if self.end == float("inf"):
            self.clock.setText("不限时")
        elif self.end <= time.monotonic():
            self.grade()
        else:
            self.clock.setText("%02d:%02d" % divmod(int(self.end - time.monotonic()) + 1, 60))

    def count_time(self):
        now = min(time.monotonic(), self.end)
        self.times[section_name(self.rows[self.index]["uid"])] += now - self.since
        self.since = now

    def choose(self, index):
        if self.done_grading or index < 0:
            return
        if time.monotonic() >= self.end:
            self.grade()
            return
        row = self.rows[self.index]
        self.answers[row["uid"]] = row["choices"][index][0]
        self.navigation()

    def navigation(self):
        for i, control in enumerate(self.numbers):
            row = self.rows[i]
            value = self.answers.get(row["uid"])
            suffix = (" ✓" if value == row["answer"] else " ×") if self.done_grading else (" •" if value else "")
            control.setText(str(i + 1) + suffix)
            control.setChecked(i == self.index)
        if not self.done_grading:
            self.summary.setText(f"已答 {len(self.answers)} / {len(self.rows)}")

    def move(self, index):
        if not self.done_grading:
            self.count_time()
        self.index = index
        self.navigation()
        row = self.rows[index]
        self.title.setText(f"{paper_title(row)} · {section_name(row['uid'])} · 第 {row['q_no']} 题")
        self.stem.setText(row.get("stem") or "")
        self.passage.setPlainText(row["context"])
        self.choices.blockSignals(True)
        self.choices.clear()
        selected = self.answers.get(row["uid"])
        for i, (key, text) in enumerate(row["choices"]):
            QListWidgetItem(f"{key}. {text}", self.choices)
            if selected == key:
                self.choices.setCurrentRow(i)
        self.choices.blockSignals(False)
        self.next.setEnabled(index + 1 < len(self.rows))
        if self.done_grading:
            self.cause.setVisible(selected != row["answer"])
            self.analysis.setPlainText(f"作答 {selected or '未答'} · 正确答案 {row['answer']}\n"
                                       + (row.get("analysis_text") or "原卷未提供解析"))

    def grade(self):
        if self.done_grading:
            self.accept()
            return
        self.timer.stop()
        self.count_time()
        try:
            save_drill(self.window, self.rows, self.answers)
        except (OSError, ValueError):
            self.summary.setText("保存失败，请检查磁盘空间后重试。")
            return
        self.done_grading = True
        correct = [row for row in self.rows if self.answers.get(row["uid"]) == row["answer"]]
        won = sum(not row["resolved"] for row in correct)
        times = " · ".join(f"{name} {int(value)} 秒" for name, value in self.times.items())
        self.summary.setText(f"正确率 {int(len(correct) * 100 / len(self.rows) + .5)}% · 攻克 {won} 题 · {times}")
        self.clock.setText("逐题解析")
        self.choices.setEnabled(False)
        self.analysis.show()
        self.layout().insertWidget(self.layout().count() - 1,
                                   video_button(self, self.window, lambda: self.rows[self.index]))
        self.cause = button("错因标签", self.edit_cause, "Quiet")
        self.layout().insertWidget(self.layout().count() - 1, self.cause)
        self.submit.setText("返回错题拾遗")
        self.move(0)

    def edit_cause(self):
        from reading_widgets import CauseEditor
        editor = CauseEditor(self, self.window, self.rows[self.index]["uid"])
        editor.exec()
        editor.deleteLater()

    def done(self, result):
        self.timer.stop()
        super().done(result)


class ActivityCalendar(QWidget):
    def __init__(self, window):
        super().__init__()
        self.window = window
        layout = QVBoxLayout(self)
        card, body = box("Card", 18, 8)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.addWidget(card)
        body.addLayout(toolbar(label("近 90 天研习热力图", "Heading"), None,
                               button("导出备考周报 Markdown", lambda: window.study_action(self.export))))
        self.grid = QGridLayout()
        self.grid.setSpacing(4)
        body.addLayout(self.grid)
        for i, name in enumerate("一二三四五六日"):
            self.grid.addWidget(label(name, "Muted"), i, 0)
        self.detail = label("")
        self.tiles = [button("", lambda n=i: self.detail.setText(self.days[n].detail)) for i in range(90)]
        body.addWidget(self.detail)
        stats, panel = box("Card", 18, 8)
        layout.addWidget(stats)
        panel.addWidget(label("高频错因分布", "Heading"))
        self.cause_bars = label("")
        self.tips = label("", "Muted")
        panel.addWidget(self.cause_bars)
        panel.addWidget(self.tips)

    def refresh(self, records):
        snapshot = current_snapshot(self.window)
        self.days = activity_days(snapshot, records)
        rows = wrong_rows((snapshot.get("study") or {}).get("wrong_book", []), records)
        total, distribution, self.reminders = cause_stats(records, [r["uid"] for r in rows if not r.get("resolved")])
        self.cause_bars.setText((f"按 {total} 道已标注待攻克题统计 · 可多选，占比合计可超过 100%\n"
                                 + "    /    ".join(distribution)) if total else "在错题详情标注错因，查看防坑重点。")
        self.tips.setText("防坑重点 Top 3\n" + "\n".join(self.reminders) if total else "")
        offset = self.days[0].day.weekday()
        for i, (tile, day) in enumerate(zip(self.tiles, self.days)):
            col, row = divmod(offset + i, 7)
            self.grid.addWidget(tile, row, 1 + col)
            tile.setText(day.day.strftime("%m/%d"))
            tile.setToolTip(day.detail)
            tile.setAccessibleName(day.detail)
            color = ("#e9e6da", "#c2d1b5", "#87a78b", "#426a58")[day.level]
            ink = "#ffffff" if day.level == 3 else "#162f26"
            tile.setStyleSheet(f"QPushButton {{background:{color};color:{ink};font-size:11px;padding:1px;"
                               "min-width:0;min-height:23px;border-radius:4px;} QPushButton:hover {border:1px solid #a07a3a;}")
        self.detail.setText(self.days[-1].detail)

    def export(self):
        path, _ = QFileDialog.getSaveFileName(self, "导出备考周报", "备考周报.md", "Markdown (*.md)")
        if path:
            Path(path).write_text(weekly_markdown(self.days, getattr(self, "reminders", ())), encoding="utf-8")
