from html import escape
import json
from pathlib import Path, PurePosixPath
from random import Random
import re
import sys
import time
from datetime import datetime
from uuid import uuid4

from PySide6.QtCore import QEvent, QSize, QThreadPool, QTimer, QUrl, Qt, Signal
from PySide6.QtGui import QBrush, QColor, QDesktopServices, QKeySequence, QPixmap, QShortcut, QTextCharFormat, QTextCursor
from PySide6.QtMultimedia import QAudioOutput, QMediaPlayer
from PySide6.QtWidgets import (QApplication, QButtonGroup, QCheckBox, QDialog, QFileDialog, QFrame, QHBoxLayout,
    QAbstractSpinBox, QComboBox, QLineEdit, QPlainTextEdit, QInputDialog, QLabel, QListView, QListWidget, QListWidgetItem, QMenu, QMessageBox, QRadioButton, QScrollArea, QSlider, QSplitter,
    QSizePolicy, QStackedWidget, QTabWidget, QTextEdit, QVBoxLayout, QWidget)

from prompts import build_question_prompt
from runtime import ASSETS, EXAMS, exam_of, paper_title, read_json, section_title, write_json
from dictation import DictationDialog, timestamp
from mock_exam import MockClock, MockReport
from ui import (ChoiceBox, Job, block_text, box, button, choose, join_pdf_lines, label, material_for, material_text,
                progress_bar, question_options, reader, reading_scale_choice, READING_SCALES, rounded_menu,
                scale_editing_document, set_reading_document, theme_colors, toolbar)
from video_dialog import video_button
from reading_widgets import BlockLayer, cause_button, structure_selections
from vocabulary import selected_sentence
from cloud_sync import loaded_web_records, merge_web_records, set_review_mastery, web_records_path
from study_tools import composition_export, task_rubric, word_counts


def clock(seconds):
    seconds = max(0, int(seconds))
    return f"{seconds // 60:02d}:{seconds % 60:02d}"


EXAM_SHORT = {"cet4": "四级", "cet6": "六级", "kaoyan": "考研", "esq": "ESQ"}


def paper_thread_info(row):
    key = (row or {}).get("paper_key") or ""
    if not key:
        return None, ""
    prefix = EXAM_SHORT.get(exam_of(row), "")
    title = paper_title(row)
    return key, f"{prefix} · {title}" if prefix else title


def question_listening_references(question, materials):
    """Extract the active recording text and the question's own explanation."""
    group_key = question.get("group_key")
    material = materials.get(group_key) or materials.get("main") or {}
    content = material.get("content") or {}
    groups = content.get("groups") or []
    transcript = ""
    if not groups:
        transcript = block_text(content.get("transcript"))
    else:
        number = question.get("q_no")
        for group in groups:
            if not isinstance(group, dict):
                continue
            first, last = group.get("from"), group.get("to")
            if all(isinstance(value, int) for value in (number, first, last)):
                matches = first <= number <= last
            else:
                matches = bool(group_key and group.get("key") == group_key)
            if matches:
                transcript = block_text(group.get("lines"))
                break
    return transcript, block_text(question.get("analysis_text"))


def clear(layout):
    while layout.count():
        item = layout.takeAt(0)
        if item.widget() is not None:
            item.widget().deleteLater()


def open_url(text):
    url = QUrl(text)
    if url.scheme() not in {"https", "http"} or not url.host():
        raise ValueError("链接地址无效。")
    QDesktopServices.openUrl(url)


STRUCTURE = re.compile(
    r"(\b(?:provided[ \t]+that|although|though|whereas|while|however|nevertheless|therefore|unless)\b)|"
    r"(\b(?:that|which|who|whom|whose|where|when|whether|what)\b)|"
    r"\([^()\r\n]{1,160}\)|—[^—\r\n]{1,160}—|[;；]", re.I | re.ASCII)


def structure_ranges(text):
    # QTextCursor positions count UTF-16 units, including two for astral code points.
    previous = units = 0
    for match in STRUCTURE.finditer(text):
        start = units + len(text[previous:match.start()].encode("utf-16-le")) // 2
        previous = match.end()
        units = start + len(match[0].encode("utf-16-le")) // 2
        yield start, units, "logic" if match[1] else "clause" if match[2] else "aside"


class Audio(QWidget):
    markers_changed = Signal()

    def __init__(self, content):
        super().__init__()
        self.content = content
        # Packaged builds copy these files; use the same source data in a development checkout.
        self.cues = {}
        for name in ("cet4ListeningCues.json", "cet6ListeningCues.json"):
            path = ASSETS / name
            if not path.is_file() and not getattr(sys, "frozen", False):
                path = ASSETS.parents[1] / "frontend" / "src" / name
            self.cues.update(read_json(path, {}))
        self.position_by_paper = {}
        self.key = ""
        self.asset = ""
        self.initial_seek = 0
        self.job = None
        self.needs_play = False
        self.marker_a = self.marker_b = None
        self.output = QAudioOutput(self)
        self.player = QMediaPlayer(self)
        self.player.setAudioOutput(self.output)
        self.output.setVolume(0.75)
        body = QVBoxLayout(self)
        body.setContentsMargins(0, 0, 0, 0)
        body.setSpacing(6)
        self.toggle = button("播放", self.play, "Primary")
        self.time = label("00:00 / 00:00", "PhoneticsBadge")
        self.time.setWordWrap(False)
        self.slider = QSlider(Qt.Orientation.Horizontal)
        self.slider.setRange(0, 0)
        self.slider.setEnabled(False)
        self.slider.setAccessibleName("听力播放进度")
        self.slider.sliderMoved.connect(self.player.setPosition)
        self.slider.sliderReleased.connect(lambda: self.player.setPosition(self.slider.value()))
        self.slider.actionTriggered.connect(lambda _: self.player.setPosition(self.slider.sliderPosition()))
        self.speed = ChoiceBox()
        for rate in (0.75, 1.0, 1.25, 1.5, 2.0):
            self.speed.addItem(f"{rate:.2f}×", rate)
        self.speed.setCurrentIndex(1)
        self.speed.setAccessibleName("听力播放速度")
        self.speed.currentIndexChanged.connect(lambda _: self.player.setPlaybackRate(self.speed.currentData()))
        self.passages = ChoiceBox()
        self.passages.setMinimumWidth(148)
        self.passages.setAccessibleName("听力篇目")
        self.passages.activated.connect(self.jump_passage)
        self.volume = QSlider(Qt.Orientation.Horizontal)
        self.volume.setRange(0, 100)
        self.volume.setValue(75)
        self.volume.setFixedWidth(70)
        self.volume.setAccessibleName("听力音量")
        self.volume.valueChanged.connect(lambda value: self.output.setVolume(value / 100))
        body.addLayout(toolbar(self.toggle, self.time, None, label("倍速", "Muted"), self.speed, self.passages,
                               label("音量", "Muted"), self.volume))
        body.addWidget(self.slider)
        self.back = button("快退 3 秒", lambda: self.seek_by(-3000), "Quiet")
        self.forward = button("快进 3 秒", lambda: self.seek_by(3000), "Quiet")
        self.set_a = button("设 A 点", lambda: self.set_marker(True), "AccentSoft")
        self.set_b = button("设 B 点", lambda: self.set_marker(False), "AccentSoft")
        self.clear_repeat = button("清除复读", self.clear_markers, "Quiet")
        self.loop = QCheckBox("循环 A–B")
        self.loop.hide()
        self.range = label("", "MonoLabel")
        self.range.setWordWrap(False)
        self.loop_timer = QTimer(self, interval=30)
        self.loop_timer.timeout.connect(lambda: self.repeat_position(self.player.position()))
        self.loop.toggled.connect(self.update_repeat_timer)
        body.addLayout(toolbar(self.back, self.forward, None, self.set_a, self.set_b, self.clear_repeat, self.loop, self.range))
        self.feedback = label("", "Muted")
        body.addWidget(self.feedback)
        self.player.positionChanged.connect(self._position_changed)
        self.player.positionChanged.connect(self.check_repeat_position, Qt.ConnectionType.QueuedConnection)
        self.player.durationChanged.connect(self._duration_changed)
        self.player.playbackStateChanged.connect(lambda _: self._caption())
        self.player.playbackStateChanged.connect(self.update_repeat_timer)
        self.player.mediaStatusChanged.connect(self.restart_at_end, Qt.ConnectionType.QueuedConnection)
        self.player.seekableChanged.connect(self.refresh_range)
        self.player.errorOccurred.connect(self._error)
        hint = "空格 播放/暂停　[ ] 标记 A/B　R 重听本段　, . 前后 3 秒（输入时停用）"
        self.toggle.setToolTip(hint)
        body.addWidget(label(hint, "Muted"))
        self.replay_once = False
        self.refresh_range()

    def select(self, key, asset):
        if key == self.key and asset == self.asset:
            return
        track_changed = key == self.key and asset != self.asset
        if self.key:
            if not self.player.source().isEmpty():
                self.position_by_paper[self.key] = self.player.position()
        self.stop_download()
        self.player.setSource(QUrl())
        self.clear_markers()
        self.key, self.asset = key, asset
        self.needs_play = False
        self.initial_seek = 0 if track_changed else self.position_by_paper.get(key, 0)
        self.passages.clear()
        self.passages.addItem("跳到篇目", -1)
        self.passages.setEnabled(False)
        self.toggle.setEnabled(self.content.audio_available(asset))
        self.feedback.setText("" if self.toggle.isEnabled() else "该套试卷暂无音频。")
        self._caption()

    def _caption(self):
        if self.job:
            text = "取消下载"
        elif self.player.playbackState() == QMediaPlayer.PlaybackState.PlayingState:
            text = "暂停"
        elif self.content.audio_available(self.asset) and not self.content.audio_path(self.asset):
            text = "读取并播放" if read_json(self.content.archive_paths, {}).get("audio") else "下载并播放"
        else:
            text = "播放"
        self.toggle.setText(text)

    def play(self):
        self.replay_once = False
        if self.job:
            self.job.stop.set()
            self.feedback.setText("正在取消下载…")
            return
        if not self.content.audio_available(self.asset):
            return
        if not self.player.source().isEmpty():
            if self.player.playbackState() == QMediaPlayer.PlaybackState.PlayingState:
                self.player.pause()
            else:
                if self.loop.isChecked() and self.valid_interval():
                    if not self.marker_a <= self.player.position() < self.marker_b:
                        self.player.setPosition(self.marker_a)
                elif self.player.duration() > 0 and self.player.position() >= self.player.duration() - 250:
                    self.player.setPosition(0)
                self.player.play()
            return
        existing = self.content.audio_path(self.asset)
        if existing:
            self._open(existing)
            return
        asset = self.asset
        job = self.job = Job(lambda status, stop: self.content.fetch("audio", asset, status, stop))
        self.feedback.setText("正在获取本套听力…")

        def progress(percent):
            if job == self.job:
                self.feedback.setText(f"正在获取本套听力 · {percent}%")

        def done(path):
            if job == self.job:
                self.job = None
                self._open(path)

        def failed(message):
            if job == self.job:
                self.job = None
                self.feedback.setText(message)
                self._caption()

        job.signals.progress.connect(progress, Qt.ConnectionType.QueuedConnection)
        job.signals.succeeded.connect(done, Qt.ConnectionType.QueuedConnection)
        job.signals.failed.connect(failed, Qt.ConnectionType.QueuedConnection)
        QThreadPool.globalInstance().start(job)
        self._caption()

    def _open(self, path):
        self.needs_play = True
        self.player.setSource(QUrl.fromLocalFile(str(path)))
        self.feedback.setText("本套听力已缓存，可以离线播放。")
        self.player.play()
        self._caption()

    def _position_changed(self, position):
        if not self.slider.isSliderDown():
            self.slider.setValue(position)
        self.time.setText(f"{clock(position / 1000)} / {clock(self.player.duration() / 1000)}")

    def _duration_changed(self, duration):
        self.slider.setMaximum(duration)
        self.slider.setEnabled(duration > 0)
        self.refresh_range()
        self._position_changed(self.player.position())
        if not duration:
            return
        if self.initial_seek:
            self.player.setPosition(min(self.initial_seek, duration))
            self.initial_seek = 0
        if self.needs_play:
            self.needs_play = False
            self.player.play()
        cues = self.cues.get(self.key) or {}
        if abs(cues.get("duration", 0) - duration / 1000) <= 1.5:
            for cue in cues.get("cues", []):
                ms = int(cue["start"] * 1000)
                if 0 <= ms < duration:
                    self.passages.addItem(f"第 {cue['number']} 篇 · {cue['from']}–{cue['to']} 题", ms)
        self.passages.setEnabled(self.passages.count() > 1)

    def showEvent(self, event):
        super().showEvent(event)
        QApplication.instance().installEventFilter(self)

    def hideEvent(self, event):
        QApplication.instance().removeEventFilter(self)
        super().hideEvent(event)

    def eventFilter(self, target, event):
        if (event.type() != QEvent.Type.KeyPress or event.isAutoRepeat() or event.modifiers()
                or not isinstance(target, QWidget) or target.window() is not self.window()
                or isinstance(target, (QLineEdit, QComboBox, QAbstractSpinBox, QRadioButton, QCheckBox))
                or isinstance(target, (QTextEdit, QPlainTextEdit)) and not target.isReadOnly()):
            return False
        actions = {Qt.Key.Key_Space: self.play, Qt.Key.Key_R: self.replay_segment,
                   Qt.Key.Key_BracketLeft: lambda: self.set_marker(True),
                   Qt.Key.Key_BracketRight: lambda: self.set_marker(False),
                   Qt.Key.Key_Comma: lambda: self.seek_by(-3000), Qt.Key.Key_Period: lambda: self.seek_by(3000)}
        action = actions.get(event.key())
        if action:
            action()
            return True
        return False

    def replay_segment(self):
        if not self.valid_interval():
            self.feedback.setText("先用 [ 和 ] 选取 A–B 区间。")
            return
        self.replay_once = True
        self.player.setPosition(self.marker_a)
        self.player.play()
        self.update_repeat_timer()

    def seek_by(self, offset):
        if self.player.isSeekable():
            self.player.setPosition(max(0, min(self.player.position() + offset, self.player.duration())))

    def valid_interval(self):
        return (self.marker_a is not None and self.marker_b is not None
                and 0 <= self.marker_a <= self.marker_b - 300 and self.marker_b <= self.player.duration())

    def set_markers(self, a, b):
        self.replay_once = False
        self.marker_a, self.marker_b = a, b
        self.refresh_range()
        self.markers_changed.emit()

    def set_marker(self, beginning):
        if not self.player.isSeekable() or self.player.duration() <= 0:
            return
        point = self.player.position()
        if beginning:
            b = self.marker_b if self.marker_b is not None and self.marker_b >= point + 300 else None
            self.set_markers(point, b)
        elif self.marker_a is not None and point >= self.marker_a + 300:
            self.set_markers(self.marker_a, point)
            if self.loop.isHidden():
                self.loop.setChecked(True)
                self.player.setPosition(self.marker_a)
        else:
            self.feedback.setText("B 点须至少晚于 A 点 0.3 秒。")
            return
        self.feedback.clear()

    def clear_markers(self):
        self.loop.setChecked(False)
        self.set_markers(None, None)
        self.feedback.clear()

    def refresh_range(self, *_):
        ready = self.player.isSeekable() and self.player.duration() > 0
        for control in (self.back, self.forward, self.set_a):
            control.setEnabled(ready)
        self.set_b.setEnabled(ready and self.marker_a is not None)
        self.clear_repeat.setEnabled(self.marker_a is not None or self.marker_b is not None)
        self.loop.setEnabled(ready and self.valid_interval())
        if not self.loop.isEnabled():
            self.loop.setChecked(False)
        a = timestamp(self.marker_a) if self.marker_a is not None else "—"
        b = timestamp(self.marker_b) if self.marker_b is not None else "—"
        self.range.setText(f"A {a}   B {b}")

    def update_repeat_timer(self, *_):
        if (self.replay_once or self.loop.isChecked()) and self.player.playbackState() == QMediaPlayer.PlaybackState.PlayingState:
            self.loop_timer.start()
        else:
            self.loop_timer.stop()

    def repeat_position(self, position):
        if self.replay_once and self.valid_interval() and position >= self.marker_b:
            self.replay_once = False
            self.player.pause()
            self.player.setPosition(self.marker_a)
            return
        if (self.loop.isChecked() and self.valid_interval() and position >= self.marker_b
                and self.player.mediaStatus() != QMediaPlayer.MediaStatus.EndOfMedia):
            self.player.setPosition(self.marker_a)

    def check_repeat_position(self, _):
        self.repeat_position(self.player.position())

    def restart_at_end(self, status):
        if (status == self.player.mediaStatus() == QMediaPlayer.MediaStatus.EndOfMedia
                and self.loop.isChecked() and self.valid_interval()):
            self.player.setPosition(self.marker_a)
            self.player.play()

    def jump_passage(self, index):
        value = self.passages.itemData(index)
        if value is not None and value >= 0:
            self.player.setPosition(value)
            self.passages.setCurrentIndex(0)

    def _error(self, _, message):
        self.feedback.setText(f"音频播放失败。{message}")
        self.player.setSource(QUrl())
        self._caption()

    def stop_download(self):
        if self.job:
            self.job.stop.set()
            self.job = None

    def close_media(self):
        self.replay_once = False
        self.stop_download()
        self.loop_timer.stop()
        self.needs_play = False
        self.player.setSource(QUrl())

    def snapshot(self):
        if not self.key:
            return "", 0
        return self.key, self.position_by_paper.get(self.key, 0) / 1000 if self.player.source().isEmpty() else self.player.position() / 1000


class QuestionDetail(QDialog):
    def __init__(self, parent, api, item, assistant=None, *, video_window=None):
        super().__init__(parent)
        self.api, self.item = api, item
        self.assistant = assistant
        self.setWindowTitle("题目精解 · 素笺研习")
        self.resize(850, 680)
        layout = QVBoxLayout(self)
        layout.setContentsMargins(22, 16, 22, 18)
        layout.addWidget(label(f"{section_title(item)} · 第 {item.get('q_no', '—')} 题", "Heading"))
        self.content = reader()
        layout.addWidget(self.content, 3)
        if video_window is not None:
            layout.addWidget(video_button(self, video_window, lambda: self.item))
            if item.get("wrong"):
                layout.addWidget(cause_button(self, video_window, item["uid"]))
        layout.addWidget(label("我的笔记", "Heading"))
        self.note = QTextEdit(placeholderText="记录题意、失分原因或者解题方法")
        self.note.setPlainText(item.get("note") or "")
        layout.addWidget(self.note, 1)
        self.favorite = button("", self.toggle_favorite)
        self.help_button = button("AI 析错", self.ask)
        self.sentence_help = button("拆长难句", lambda: self.ask("sentence"))
        if assistant is None:
            self.help_button.hide()
            self.sentence_help.hide()
        elif item.get("section") == "listening":
            self.sentence_help.setVisible(bool(self.listening_references()[0]))
        self.render()
        layout.addLayout(toolbar(self.favorite, button("校正题干或答案", self.correct), self.help_button, self.sentence_help, None,
                                 button("保存笔记", self.save_note, "Primary"), button("关闭", self.accept)))

    def listening_references(self):
        materials = {row.get("group_key") or "main": row for row in self.item.get("materials") or []}
        return question_listening_references(self.item, materials)

    def ask(self, mode="options"):
        if self.assistant:
            tid, ttitle = paper_thread_info(self.item)
            selected, sentence = selected_sentence(self.content.textCursor())
            materials = self.item.get("materials") or []
            group = self.item.get("group_key") or "main"
            material_row = next((row for row in materials if row.get("group_key") == group), materials[0] if materials else {})
            material, analysis = material_text(material_row, self.item["section"]), ""
            if self.item.get("section") == "listening":
                material, analysis = self.listening_references()
                if mode != "sentence":
                    mode = "listening_review" if material or analysis else "listening_preview"
                if sentence not in material:
                    selected = sentence = ""
            draft = build_question_prompt(
                mode=mode,
                exam_name=EXAMS.get(exam_of(self.item), ""),
                paper_name=paper_title(self.item),
                section_name=section_title(self.item),
                q_no=str(self.item.get("q_no", "—")),
                qtype=self.item.get("qtype", ""),
                stem=str(self.item.get("stem") or self.item.get("preview") or ""),
                options=question_options(self.item, {}),
                reference_answer=str(self.item.get("answer") or self.item.get("answer_word") or ""),
                user_answer=str(self.item.get("user_answer") or getattr(self.parent(), "answers", {}).get(self.item["uid"]) or ""),
                selected=selected,
                sentence=sentence,
                material=material,
                reference_analysis=analysis,
                reviewing=True,
            )
            self.assistant(draft[:24000], self, task=mode, thread_id=tid, thread_title=ttitle)

    def render(self):
        item = self.item
        parts = [item.get("stem") or item.get("preview") or "",
                 "    ".join(f"{key}  {value}" for key, value in question_options(item, {})),
                 "参考答案  " + str(item.get("answer") or item.get("answer_word") or "—"),
                 item.get("analysis_text") or ""]
        for key in ("answer_check", "evidence", "external_evidence", "analysis"):
            if item.get(key):
                parts.append(block_text(item[key]))
        for material in item.get("materials") or []:
            parts.append(material_text(material, item.get("section"), True))
            if material.get("analysis_text"):
                parts.append(material["analysis_text"])
        set_reading_document(self.content, "\n\n".join(str(p) for p in parts if p))
        self.favorite.setText("取消收藏" if item.get("favorite") else "收藏此题")
        if item.get("section") == "listening":
            has_reference = any(self.listening_references())
            self.help_button.setText("AI 听力复盘" if has_reference else "AI 解读选项")
            self.help_button.setEnabled(has_reference or bool(question_options(item, {})))

    def act(self, work):
        try:
            work()
        except Exception as error:
            QMessageBox.warning(self, "题目详情", str(error))

    def toggle_favorite(self):
        def toggle():
            value = bool(self.item.get("favorite"))
            self.api.request(f"favorites/{self.item['uid']}", "DELETE" if value else "POST")
            self.item["favorite"] = not value
            self.render()
        self.act(toggle)

    def save_note(self):
        def save():
            self.api.request(f"notes/{self.item['uid']}", "PUT", data={"text": self.note.toPlainText()})
            self.accept()
        self.act(save)

    def correct(self):
        name, ok = QInputDialog.getItem(self, "人工校正", "修改哪一项", ["参考答案", "题干"], 0, False)
        if not ok:
            return
        key = "answer" if name == "参考答案" else "stem"
        value, ok = QInputDialog.getMultiLineText(self, "人工校正", name, str(self.item.get(key) or ""))
        if not ok or not choose(self, "应用此校正，并以本次内容覆盖本机题库中的这道题？"):
            return
        def apply():
            self.api.request(f"questions/{self.item['uid']}/fix", "POST", data={"field": key, "value": value or None})
            self.item[key] = value
            self.render()
        self.act(apply)


class AnswerChoice(QFrame):
    def __init__(self, caption, value):
        super().__init__()
        self._caption = caption
        self._verdict = ""
        self.setObjectName("AnswerChoice")
        row = QHBoxLayout(self)
        row.setContentsMargins(14, 11, 14, 11)
        row.setSpacing(12)
        self.radio = QRadioButton(f"{caption}")
        self.radio.setObjectName("OptionLetter")
        self.radio.setAccessibleName(f"选项 {caption} {value}")
        row.addWidget(self.radio, 0, Qt.AlignmentFlag.AlignTop)
        self.text = label(str(value))
        self.text.setTextInteractionFlags(Qt.TextInteractionFlag.TextSelectableByMouse)
        self.text.installEventFilter(self)
        self.installEventFilter(self)
        row.addWidget(self.text, 1)
        self.radio.toggled.connect(self.update_selection)

    def eventFilter(self, target, event):
        if (event.type() == QEvent.Type.MouseButtonRelease and event.button() == Qt.MouseButton.LeftButton
                and self.radio.isEnabled() and (target is self or not self.text.hasSelectedText())):
            self.radio.click()
            return True
        return super().eventFilter(target, event)

    def _repolish(self):
        for widget in (self, self.radio):
            widget.style().unpolish(widget)
            widget.style().polish(widget)
            widget.update()

    def set_verdict(self, state):
        self._verdict = state or ""
        self.setProperty("verdict", self._verdict)
        if self._verdict == "correct":
            self.radio.setText(f"{self._caption} ✓")
            self.radio.setProperty("state", "correct")
        elif self._verdict == "wrong":
            self.radio.setText(f"{self._caption} ✗")
            self.radio.setProperty("state", "wrong")
        else:
            self.radio.setText(f"{self._caption}")
            self.radio.setProperty("state", "chosen" if self.radio.isChecked() else "")
        self._repolish()

    def update_selection(self, selected):
        self.setProperty("chosen", selected)
        if not self._verdict:
            self.radio.setProperty("state", "chosen" if selected else "")
        self._repolish()


class Practice(QDialog):
    def __init__(self, parent, sid):
        super().__init__(parent)
        self.app = parent
        self.api = parent.api
        self.sid = sid
        self.model = self.api.request(f"sessions/{sid}")
        self.session = self.model["session"]
        self.paper = self.model["paper"]
        self.questions = self.model["questions"]
        if not self.questions:
            raise RuntimeError("这次练习没有题目。")
        self.answers = dict(self.session.get("answers") or {})
        self.cleared_answers = set()
        self.pending_compositions = {}
        self.audio_paths = {self.paper["paper_key"]: self.paper.get("audio_path") or ""}
        self.selected = 0
        self.elapsed = int(self.session.get("elapsed_sec") or 0)
        self.started = None if self.session.get("timer_paused") else time.monotonic()
        self.updated = False
        self.reviewing = bool(self.session.get("submitted_at"))
        self.is_wrong_redo = self.session.get("mode") == "wrong_redo"
        self.redo_keys = {}
        self.mock_clock = MockClock(self.session["mock"]) if self.session.get("mock") else None
        self.listening = self.session.get("mode") == "redo" and all(q["section"] == "listening" for q in self.questions)
        self.image_job = None
        self.setWindowTitle("研习案台 · 素笺研习")
        self.setMinimumSize(940, 600)
        saved_size = parent.prefs.get("practice_size") if isinstance(getattr(parent, "prefs", None), dict) else None
        target_w, target_h = (int(saved_size[0]), int(saved_size[1])) if (isinstance(saved_size, list) and len(saved_size) == 2) else (1280, 780)
        screen = parent.screen().availableGeometry() if parent.screen() is not None else None
        if screen is not None and QApplication.platformName() != "offscreen":
            target_w = min(max(940, target_w), max(940, screen.width() - 32))
            target_h = min(max(600, target_h), max(600, screen.height() - 48))
        self.resize(target_w, target_h)
        shell = QVBoxLayout(self)
        shell.setContentsMargins(20, 14, 20, 14)
        shell.setSpacing(10)
        title = paper_title(self.paper)
        mode = "听力专项" if self.listening else {"full": "整卷练习", "passage": "篇目练习",
                                                    "mock": "限时模考"}.get(self.session["mode"], "复习练习")
        header, header_body = box("Flat", 0, 5)
        self.title = label(f"{title}  /  {mode}", "Muted")
        self.timer_control = button("", self.toggle_timer)
        self.timer_control.setToolTip("暂停或继续计时。答题和听力仍可操作。")
        self.save_button = button("保存进度", self.manual_save)
        self.submit_button = button("交卷", self.submit, "Primary")
        self.submit_button.setMinimumWidth(96)
        title_block = QVBoxLayout()
        title_block.setSpacing(2)
        title_block.addWidget(label("研习案台", "Title"))
        title_block.addWidget(self.title)
        self.desk_mode = "mock" if self.mock_clock else (
            parent.prefs.get("practice_mode", "standard")
            if parent.prefs.get("practice_mode") in ("standard", "intensive", "mock") else "standard"
        )
        self.sheet_open = bool(parent.prefs.get("practice_sheet_open", True)) if self.desk_mode == "standard" else True
        self.short_sheet_open = bool(parent.prefs.get("practice_short_sheet_open", False))
        mode_track = QFrame()
        mode_track.setObjectName("SegmentTrack")
        mode_row = QHBoxLayout(mode_track)
        mode_row.setContentsMargins(3, 3, 3, 3)
        mode_row.setSpacing(2)
        self.mode_group = QButtonGroup(self)
        self.mode_buttons = {}
        for m_key, m_label in (("standard", "标准模式"), ("intensive", "精读模式"), ("mock", "模考模式")):
            btn = button(m_label, lambda k=m_key: self.set_desk_mode(k), "Segment")
            btn.setCheckable(True)
            btn.setChecked(self.desk_mode == m_key)
            self.mode_group.addButton(btn)
            self.mode_buttons[m_key] = btn
            mode_row.addWidget(btn)
        self.sheet_toggle = button("答题卡", self.toggle_answer_sheet, "Quiet")
        self.sheet_toggle.setToolTip("展开或折叠右侧答题卡")
        self.reading_scale = reading_scale_choice(parent.book.study.setting("reading_scale"))
        self.zen_button = button("沉浸书斋", self.toggle_zen, "Quiet")
        self.zen_focus = button(parent.focus_button.text(), parent.open_focus, "Quiet")
        self.zen_ambient = button(parent.ambient_button.text(), parent.open_ambient, "Quiet")
        self.zen = False
        self.zen_focus.hide()
        self.zen_ambient.hide()
        header_row = toolbar(mode_track, self.sheet_toggle, self.reading_scale, self.zen_button, self.zen_focus, self.zen_ambient,
                             self.timer_control, button("返回", self.close, "Quiet"))
        header_row.insertLayout(0, title_block, 1)
        header_body.addLayout(header_row)
        self.result = label("", "Kicker")
        self.mock_report = button("模考复盘", self.show_mock_report)
        header_body.addLayout(toolbar(self.result, None, self.mock_report))
        shell.addWidget(header)
        self.progress = progress_bar(len(self.questions))
        self.progress.setAccessibleName("本次答题进度")
        shell.addWidget(self.progress)

        self.audio = Audio(self.app.content)
        previous = self.session.get("audio_paper_key")
        if previous:
            self.audio.position_by_paper[previous] = int(1000 * (self.session.get("audio_pos") or 0))
        self.audio_shelf, audio_body = box("AudioShelf", 14, 6)
        self.dictation = button("精听与听写", self.open_dictation, "AccentSoft")
        audio_body.addLayout(toolbar(label("听力播放器", "Heading"), None, self.dictation))
        audio_body.addWidget(self.audio)
        shell.addWidget(self.audio_shelf)

        columns = QSplitter(Qt.Orientation.Horizontal)
        columns.setChildrenCollapsible(False)
        columns.setHandleWidth(8)
        self.columns = columns
        shell.addWidget(columns, 1)
        nav, nav_body = box("Panel", 12, 8)
        self.nav_panel = nav
        nav.setMinimumWidth(196)
        nav.setMaximumWidth(280)
        self.section_filter = ChoiceBox()
        self.section_filter.addItem("全部题型", "")
        for section in dict.fromkeys(q["section"] for q in self.questions):
            self.section_filter.addItem(section_title(next(q for q in self.questions if q["section"] == section)), section)
        self.navigation = QListWidget()
        self.navigation.setObjectName("AnswerGrid")
        self.navigation.setViewMode(QListView.ViewMode.IconMode)
        self.navigation.setMovement(QListView.Movement.Static)
        self.navigation.setResizeMode(QListView.ResizeMode.Adjust)
        self.navigation.setWrapping(True)
        self.navigation.setGridSize(QSize(52, 38))
        self.navigation.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        self.navigation.setAccessibleName("答题卡")
        self.section_filter.currentIndexChanged.connect(lambda _: self.refresh_nav())
        self.navigation.currentRowChanged.connect(self.navigate)
        nav_body.addWidget(label("答题卡", "Heading"))
        nav_body.addWidget(self.section_filter)
        nav_body.addWidget(self.navigation, 1)
        self.unanswered_control = button("定位未答题", self.goto_unanswered)
        self.nav_progress = label("", "Muted")
        nav_body.addWidget(self.nav_progress)
        nav_body.addWidget(self.unanswered_control)
        self.star = button("收藏本题", self.favorite)
        nav_body.addWidget(self.star)

        middle, middle_body = box("Panel", 13, 8)
        self.material_heading = label("阅读材料", "Heading")
        self.structure = QCheckBox("句子结构")
        self.structure.setToolTip("精读：从句词下划线、逻辑词加粗、插入语及分号斜体。")
        self.structure.toggled.connect(lambda _: self.apply_marks())
        self.translation = QCheckBox("显示原文译文与参考内容")
        self.translation.setChecked(True)
        self.translation.toggled.connect(lambda _: self.render_material())
        self.image = button("查看题图", self.show_image)
        middle_body.addLayout(toolbar(self.material_heading, None, self.structure, self.image))
        self.material = reader()
        self.material.setAccessibleName("原文与材料")
        self.blocks = QCheckBox("熟词僻义 / 搭配")
        self.blocks.hide()
        self.blocks.setToolTip("点击虚线下的词块，查看释义对比和原句。")
        self.blocks.toggled.connect(lambda _: self.apply_marks())
        self.block_layer = BlockLayer(self.material, self.app, self.block_context)
        middle_body.addWidget(self.material, 1)
        middle_body.addLayout(toolbar(self.translation, None, self.blocks))
        self.pdf_button = button("原卷 PDF", self.show_pdf)
        middle_body.addLayout(toolbar(button("标记选中文本", self.mark), button("加入单词本", self.add_word), None,
                                      self.pdf_button))
        columns.addWidget(middle)

        answer, answer_body = box("Panel", 13, 8)
        self.question_title = label("", "Heading")
        self.shuffle = QCheckBox("打乱选项")
        self.shuffle.setToolTip("仅改变普通选择题的显示顺序，交卷后按原卷标号对照解析。")
        self.shuffle.setChecked(self.session.get("shuffle_choices", False))
        self.shuffle.toggled.connect(self.toggle_shuffle)
        self.stem = label("", "QuestionStem")
        self.stem.setTextFormat(Qt.TextFormat.RichText)
        self.stem.setTextInteractionFlags(Qt.TextInteractionFlag.TextSelectableByMouse)
        self.verdict = label("", "VerdictBanner")
        self.verdict.hide()
        self.detail_button = button("解析与笔记", self.details, "Quiet")
        self.redo_mastery = button("标记为已掌握", self.mark_redone, "AccentSoft")
        self.custom_audio = button("打开试卷音频", self.open_custom_audio, "Quiet")
        self.ask = button("问 AI", self.ask_assistant, "AccentSoft")
        # Sentence analysis already lives in the contextual AI menu.
        self.ask_more = button("更多 AI", style="MiniAction")
        self.ask_more.setAccessibleName("更多 AI 功能")
        self.ask_more.setToolTip("针对当前题目或选中文本选择专项 AI 功能")
        self.ask_menu = rounded_menu(self.ask_more)
        self.ask_menu.aboutToShow.connect(self._populate_ai_menu)
        self.ask_more.setMenu(self.ask_menu)
        self.prev = button("← 上一题", lambda: self.step(-1))
        self.next = button("下一题 →", lambda: self.step(1))
        question_bar = toolbar(self.question_title, self.shuffle)
        question_bar.setStretch(0, 1)
        answer_body.addLayout(question_bar)
        choice_scroll = QScrollArea()
        choice_scroll.setObjectName("AnswerOptions")
        choice_scroll.setWidgetResizable(True)
        choice_scroll.setFrameShape(choice_scroll.Shape.NoFrame)
        choice_content = QWidget()
        choice_content.setObjectName("AnswerContent")
        choice_layout = QVBoxLayout(choice_content)
        choice_layout.setContentsMargins(0, 0, 2, 2)
        choice_layout.setSpacing(7)
        choice_layout.addWidget(self.stem)
        choice_layout.addWidget(self.verdict)
        self.options_body = QVBoxLayout()
        choice_layout.addLayout(self.options_body)
        self.draft = QTextEdit(placeholderText="在这里写下草稿。")
        self.draft.setMinimumHeight(260)
        self.draft.textChanged.connect(self.update_draft)
        choice_layout.addWidget(self.draft)
        self.workshop, workshop_layout = box("Card", 12, 8)
        self.word_count = label("", "Muted")
        workshop_layout.addWidget(self.word_count)
        self.rubric_layout = QVBoxLayout()
        workshop_layout.addLayout(self.rubric_layout)
        self.finish_draft = button("完成练习", self.finish_composition)
        self.compare_draft = button("参考与精批", self.show_comparison, "Quiet")
        self.export_draft = button("导出 Markdown", self.export_composition, "Quiet")
        workshop_layout.addLayout(toolbar(self.finish_draft, self.compare_draft, self.export_draft, None))
        choice_layout.addWidget(self.workshop)
        choice_layout.addStretch(1)
        self.choice_layout = choice_layout
        choice_scroll.setWidget(choice_content)
        answer_body.addWidget(choice_scroll, 1)
        # Fit the text at the current font and scale, also after a splitter drag.
        for action in (self.detail_button, self.ask, self.ask_more):
            action.setSizePolicy(QSizePolicy.Policy.Minimum, QSizePolicy.Policy.Fixed)
        answer_body.addLayout(toolbar(self.detail_button, None, self.ask, self.ask_more))
        columns.addWidget(answer)
        self.study_panel, study_outer = box("Panel", 12, 8)
        self.study_panel.setMinimumWidth(220)
        self.study_panel.setMaximumWidth(360)
        study_outer.addWidget(label("精读助手", "Heading"))
        self.study_tabs = QTabWidget()
        study_outer.addWidget(self.study_tabs, 1)
        dict_tab = QWidget()
        dict_layout = QVBoxLayout(dict_tab)
        dict_layout.setContentsMargins(0, 8, 0, 0)
        dict_layout.setSpacing(8)
        self.dict_query = QLineEdit(placeholderText="输入或划选原文单词…")
        self.dict_query.returnPressed.connect(lambda: self.lookup_word(self.dict_query.text()))
        dict_layout.addWidget(self.dict_query)
        dict_layout.addLayout(toolbar(button("查选词", self.lookup_selected_word, "AccentSoft"),
                                      button("查询", lambda: self.lookup_word(self.dict_query.text()), "Quiet"), None))
        self.dict_result = QTextEdit()
        self.dict_result.setReadOnly(True)
        self.dict_result.setPlaceholderText("在左侧原文中划选单词后点击「查选词」，或直接输入查询本地词库。")
        dict_layout.addWidget(self.dict_result, 1)
        dict_layout.addLayout(toolbar(button("收入生词本", self.collect_lookup_word, "Secondary"), None))
        self.study_tabs.addTab(dict_tab, "词典")
        note_tab = QWidget()
        note_layout = QVBoxLayout(note_tab)
        note_layout.setContentsMargins(0, 8, 0, 0)
        note_layout.setSpacing(8)
        self.study_note = QPlainTextEdit()
        self.study_note.setPlaceholderText("记录本题长难句拆解、生词搭配或解题思路…")
        note_layout.addWidget(self.study_note, 1)
        self.study_note_status = label("", "Muted")
        note_layout.addLayout(toolbar(self.study_note_status, None, button("保存笔记", self.save_study_note, "Primary")))
        self.study_tabs.addTab(note_tab, "笔记")
        analysis_tab = QWidget()
        analysis_layout = QVBoxLayout(analysis_tab)
        analysis_layout.setContentsMargins(0, 8, 0, 0)
        analysis_layout.setSpacing(8)
        self.study_analysis = QTextEdit()
        self.study_analysis.setReadOnly(True)
        analysis_layout.addWidget(self.study_analysis, 1)
        self.study_tabs.addTab(analysis_tab, "解析")
        self._core_lexicon = None
        self.right_dock = QStackedWidget()
        self.right_dock.addWidget(nav)
        self.right_dock.addWidget(self.study_panel)
        columns.addWidget(self.right_dock)
        columns.setStretchFactor(0, 6)
        columns.setStretchFactor(1, 4)
        columns.setStretchFactor(2, 0)
        columns.splitterMoved.connect(self._remember_splitter)

        self.status = label("进度每 5 秒自动保存 · Ctrl+S 保存 · Alt+←/→ 切题", "Muted")
        self.clear_button = button("清除答案", self.clear_answer, "Quiet")
        shell.addLayout(toolbar(self.prev, self.next, self.clear_button, None, self.custom_audio,
                                self.redo_mastery, self.save_button, self.submit_button))
        self.short_strip = QFrame()
        self.short_strip.setObjectName("SegmentTrack")
        self.short_strip.setAccessibleName("短篇题号")
        numbers = QHBoxLayout(self.short_strip)
        numbers.setContentsMargins(3, 3, 3, 3)
        numbers.setSpacing(2)
        self.short_items = []
        if (len(self.questions) <= 5 and not self.mock_clock and
                all(q.get("qtype") in {"mcq", "match", "blank"} for q in self.questions)):
            for index in range(len(self.questions)):
                number = button("", lambda i=index: self.navigation.setCurrentRow(i), "Segment")
                number.setCheckable(True)
                number.setMinimumWidth(48)
                numbers.addWidget(number)
                self.short_items.append(number)
        shell.addLayout(toolbar(self.status, None, self.short_strip))
        for key, handler in (("Ctrl+S", self.manual_save), ("Alt+Left", lambda: self.step(-1)), ("Alt+Right", lambda: self.step(1))):
            shortcut = QShortcut(QKeySequence(key), self)
            shortcut.activated.connect(handler)
        self.timer = QTimer(self)
        self.timer.timeout.connect(self.tick)
        self.timer.start(1000)
        self.auto = QTimer(self)
        self.auto.timeout.connect(self.autosave)
        self.auto.start(5000)
        initial = self.session.get("current_uid")
        self.selected = next((i for i, q in enumerate(self.questions) if q["uid"] == initial), 0)
        self.refresh_nav()
        self.reading_scale.currentIndexChanged.connect(self.change_reading_scale)
        self.set_desk_mode(self.desk_mode, save=False)
        self.apply_zen(parent.zen)
        self.render_result()
        self.tick()

    def _default_splitter_sizes(self):
        total = max(900, self.width() - 48)
        if self.right_dock.isHidden():
            return [int(total * 0.60), int(total * 0.40), 0]
        dock_w = 270 if self.desk_mode == "intensive" else 210
        rest = max(540, total - dock_w)
        return [int(rest * 0.56), int(rest * 0.44), dock_w]

    def _splitter_key(self):
        return f"{self.desk_mode}:{'closed' if self.right_dock.isHidden() else 'open'}"

    def _restore_splitter(self):
        saved = (self.app.prefs.get("practice_splitters") or {}).get(self._splitter_key())
        if isinstance(saved, list) and len(saved) == 3 and all(isinstance(v, (int, float)) and v >= 0 for v in saved) and sum(saved) > 100:
            self.columns.setSizes([int(v) for v in saved])
        else:
            self.columns.setSizes(self._default_splitter_sizes())

    def _remember_splitter(self, *_):
        if not self.isVisible() or self.zen:
            return
        sizes = self.columns.sizes()
        if len(sizes) == 3 and sum(sizes) > 100:
            self.app.prefs.setdefault("practice_splitters", {})[self._splitter_key()] = sizes
            self.app.save_prefs()

    def short_layout(self):
        return bool(self.short_items) and self.desk_mode == "standard" and self.width() <= 1080

    def set_desk_mode(self, mode, save=True):
        if mode not in ("standard", "intensive", "mock"):
            mode = "standard"
        self.desk_mode = mode
        self.short_strip.setVisible(self.short_layout() and not self.short_sheet_open and not self.zen)
        for k, btn in self.mode_buttons.items():
            btn.setChecked(k == mode)
        if mode == "intensive":
            self.right_dock.setCurrentIndex(1)
            self.nav_panel.setVisible(False)
            self.study_panel.setVisible(not self.zen)
            self.right_dock.setVisible(not self.zen)
            self.sheet_toggle.setVisible(False)
            self._refresh_study_panel()
        elif mode == "mock":
            self.right_dock.setCurrentIndex(0)
            self.nav_panel.setVisible(not self.zen)
            self.right_dock.setVisible(not self.zen)
            self.sheet_toggle.setVisible(True)
            self.sheet_toggle.setText("隐藏答题卡")
        else:
            self.right_dock.setCurrentIndex(0)
            show_sheet = (self.short_sheet_open if self.short_layout() else self.sheet_open) and not self.zen
            self.nav_panel.setVisible(show_sheet)
            self.right_dock.setVisible(show_sheet)
            self.sheet_toggle.setVisible(True)
            self.sheet_toggle.setText("隐藏答题卡" if show_sheet else "答题卡")
        self._restore_splitter()
        if save and not self.mock_clock:
            self.app.prefs["practice_mode"] = mode
            self.app.save_prefs()

    def toggle_answer_sheet(self):
        if self.desk_mode == "mock":
            vis = not self.right_dock.isVisible()
            self.right_dock.setCurrentIndex(0)
            self.nav_panel.setVisible(vis)
            self.right_dock.setVisible(vis)
            self.sheet_toggle.setText("隐藏答题卡" if vis else "答题卡")
            self._restore_splitter()
            return
        if self.short_layout():
            self.short_sheet_open = not self.short_sheet_open
            self.app.prefs["practice_short_sheet_open"] = self.short_sheet_open
        else:
            self.sheet_open = not self.sheet_open
            self.app.prefs["practice_sheet_open"] = self.sheet_open
        self.app.save_prefs()
        self.set_desk_mode("standard", save=False)

    def _load_core_lexicon(self):
        if self._core_lexicon is None:
            path = ASSETS / "words.tsv"
            data = {}
            if path.is_file():
                for line in path.read_text(encoding="utf-8").splitlines():
                    if "\t" in line:
                        parts = line.split("\t")
                        data[parts[0].strip().lower()] = parts[1].strip()
            self._core_lexicon = data
        return self._core_lexicon

    def lookup_selected_word(self):
        text, _ = selected_sentence(self.material.textCursor())
        if not text:
            self.dict_result.setPlainText("请先在左侧原文中划选一个英文单词或短语，再点击「查选词」。")
            return
        self.dict_query.setText(text)
        self.lookup_word(text)

    def lookup_word(self, raw):
        term = (raw or "").strip()
        if not term:
            return
        key = term.lower()
        card = self.app.book.items.get(key)
        core_hit = self._load_core_lexicon().get(key, "")
        lines = [term]
        if card:
            phones = " · ".join(p for p in (f"美 /{card.get('usphone')}/" if card.get("usphone") else "",
                                            f"英 /{card.get('ukphone')}/" if card.get("ukphone") else "") if p)
            if phones:
                lines.append(phones)
            lines.append(f"【生词本】{card.get('meaning') or '待补充释义'}")
        if core_hit and (not card or core_hit != card.get("meaning")):
            lines.append(f"【内置词库】{core_hit}")
        if len(lines) == 1:
            lines.append("本地词库未查到此词，可点击「收入生词本」记录或使用「问 AI」辨析。")
        self.dict_result.setPlainText("\n\n".join(lines))

    def collect_lookup_word(self):
        term = self.dict_query.text().strip()
        if not term:
            self.add_word()
            return
        meaning = self._load_core_lexicon().get(term.lower(), "")
        added = self.app.book.merge([{"term": term, "meaning": meaning, "contexts": [self.block_context()]}])
        self.status.setText("已将词条收入生词本。" if added else "已更新现有词卡例句。")

    def save_study_note(self):
        uid = self.current["uid"]
        text = self.study_note.toPlainText()
        try:
            self.api.request(f"notes/{uid}", "PUT", data={"text": text})
            self.study_note_status.setText("已保存")
        except Exception as error:
            self.study_note_status.setText(str(error))

    def _refresh_study_panel(self):
        if not hasattr(self, "study_note"):
            return
        q = self.current
        uid = q["uid"]
        try:
            detail = self.api.request(f"questions/{uid}")
        except Exception:
            detail = {}
        self.study_note.blockSignals(True)
        self.study_note.setPlainText(detail.get("note") or "")
        self.study_note.blockSignals(False)
        self.study_note_status.clear()
        if not self.reviewing:
            self.study_analysis.setPlainText("交卷后在此展示参考答案、逐题解析与证据句，避免做题剧透。")
            return
        parts = [f"参考答案：{detail.get('answer') or q.get('answer') or '—'}"]
        for key in ("analysis_text", "evidence", "external_evidence", "analysis"):
            val = detail.get(key) or q.get(key)
            if val:
                parts.append(block_text(val))
        self.study_analysis.setPlainText("\n\n".join(parts))

    def resizeEvent(self, event):
        super().resizeEvent(event)
        if (getattr(self, "short_items", None) and self.desk_mode == "standard"
                and (not event.oldSize().isValid() or
                     (event.oldSize().width() <= 1080) != (event.size().width() <= 1080))):
            self.set_desk_mode("standard", save=False)

    def toggle_zen(self):
        self.apply_zen(not self.zen)
        self.app.set_zen_preference(self.zen)

    def apply_zen(self, enabled):
        self.zen = enabled
        if self.zen:
            self.short_strip.hide()
            self.nav_panel.setVisible(False)
            self.study_panel.setVisible(False)
            self.right_dock.setVisible(False)
        else:
            self.set_desk_mode(self.desk_mode, save=False)
        self.title.setVisible(not self.zen)
        self.zen_focus.setVisible(self.zen)
        self.zen_ambient.setVisible(self.zen)
        self.zen_button.setText("退出沉浸" if self.zen else "沉浸书斋")
        self.zen_focus.setText(self.app.focus_button.text())
        self.zen_ambient.setText(self.app.ambient_button.text())

    def change_reading_scale(self, _):
        self.app.book.study.set_setting("reading_scale", self.reading_scale.currentData())
        cursor = self.material.textCursor()
        anchor, position = cursor.anchor(), cursor.position()
        scroll = self.material.verticalScrollBar().value()
        self.render_material()
        cursor = self.material.textCursor()
        cursor.setPosition(anchor)
        cursor.setPosition(position, QTextCursor.MoveMode.KeepAnchor)
        self.material.setTextCursor(cursor)
        self.material.verticalScrollBar().setValue(scroll)
        self.apply_reading_scale()

    def apply_reading_scale(self):
        scale = self.reading_scale.currentData()
        _, font_scale, line_scale = READING_SCALES[scale]
        # Rich text applies the proportional line height to wrapped stems.
        stem = self.raw_stem
        self.stem.setText(f'<p style="font-size:{round(16 * font_scale)}px; line-height:{round(125 * line_scale)}%;">'
                          f'{escape(stem).replace(chr(10), "<br>")}</p>')
        blocked = self.draft.blockSignals(True)
        scale_editing_document(self.draft, scale)
        self.draft.blockSignals(blocked)

    @property
    def current(self):
        return self.questions[self.selected]

    @property
    def material_data(self):
        return material_for(self.model, self.current)

    def refresh_nav(self):
        section = self.section_filter.currentData()
        self.visible = [i for i, q in enumerate(self.questions) if not section or q["section"] == section]
        if self.selected not in self.visible:
            self.selected = self.visible[0]
        self.navigation.blockSignals(True)
        self.navigation.clear()
        for index in self.visible:
            item = QListWidgetItem(self.nav_text(index))
            item.setSizeHint(QSize(48, 34))
            item.setTextAlignment(Qt.AlignmentFlag.AlignCenter)
            item.setToolTip(section_title(self.questions[index]))
            self._style_nav_item(item, index)
            self.navigation.addItem(item)
        self.navigation.setCurrentRow(self.visible.index(self.selected))
        self.navigation.blockSignals(False)
        self.render_question()

    def _style_nav_item(self, item, index):
        q = self.questions[index]
        colors = theme_colors()
        result = ((self.session.get("result") or {}).get("detail") or {}).get(q["uid"], {}).get("verdict")
        if result == "correct":
            item.setBackground(QBrush(QColor(colors["success_bg"])))
            item.setForeground(QBrush(QColor(colors["success"])))
        elif result == "wrong":
            item.setBackground(QBrush(QColor(colors["danger_bg"])))
            item.setForeground(QBrush(QColor(colors["danger"])))
        elif self.answers.get(q["uid"]):
            item.setBackground(QBrush(QColor(colors["selected"])))
            item.setForeground(QBrush(QColor(colors["accent"])))
        else:
            item.setBackground(QBrush(QColor(colors["sheet"])))
            item.setForeground(QBrush(QColor(colors["ink"])))

    def _set_verdict(self, text, state=""):
        self.verdict.setText(text)
        self.verdict.setProperty("state", state)
        self.verdict.setVisible(bool(text))
        self.verdict.style().unpolish(self.verdict)
        self.verdict.style().polish(self.verdict)
        self.verdict.update()

    def nav_text(self, index):
        q = self.questions[index]
        result = ((self.session.get("result") or {}).get("detail") or {}).get(q["uid"], {}).get("verdict")
        symbol = {"correct": "✓", "wrong": "×"}.get(result, "•" if self.answers.get(q["uid"]) else "")
        return f"{q.get('q_no') or index + 1} {symbol}".strip()

    def update_progress(self):
        answered = sum(bool(self.answers.get(q["uid"])) for q in self.questions)
        self.progress.setValue(answered)
        self.nav_progress.setText(f"已答 {answered} / {len(self.questions)}")
        for row, control in enumerate(self.short_items):
            control.setVisible(row < len(self.visible))
            if row < len(self.visible):
                index = self.visible[row]
                control.setText(self.nav_text(index))
                control.setChecked(index == self.selected)
                q = self.questions[index]
                state = "已答" if self.answers.get(q["uid"]) else "未答"
                control.setAccessibleName(f"第 {q.get('q_no') or index + 1} 题 · {state}")

    def navigate(self, item):
        if item < 0:
            return
        self.selected = self.visible[item]
        self.updated = True
        self.render_question()

    def step(self, increment):
        row = self.navigation.currentRow() + increment
        if 0 <= row < self.navigation.count():
            self.navigation.setCurrentRow(row)

    def unanswered(self):
        return [index for index, q in enumerate(self.questions)
                if q.get("qtype") in {"mcq", "match", "blank"} and q.get("has_answer")
                and not self.answers.get(q["uid"]) and not self.is_locked(q)]

    def is_locked(self, question):
        return bool(self.mock_clock and not self.reviewing and self.mock_clock.remaining(question["section"]) <= 0)

    def goto_unanswered(self):
        pending = self.unanswered()
        if not pending:
            self.status.setText("可判分的客观题已全部作答。")
            return
        self.goto(pending[0])
        self.status.setText(f"还有 {len(pending)} 道客观题未答，已定位第一道。")

    def goto(self, index):
        self.selected = index
        self.section_filter.blockSignals(True)
        self.section_filter.setCurrentIndex(0)
        self.section_filter.blockSignals(False)
        self.refresh_nav()

    def display_options(self, question):
        options = question_options(question, self.material_data)
        if (self.reviewing or not self.shuffle.isChecked() or question.get("qtype") != "mcq"
                or len(options) != 4 or {key for key, _ in options} != set("ABCD")):
            return [(key, key, text) for key, text in options]
        rng = Random(f"{self.session['session_key']}:{question['uid']}")
        original = options[:]
        rng.shuffle(options)
        if options == original:
            options = options[1:] + options[:1]
        return [(caption, key, text) for caption, (key, text) in zip("ABCD", options)]

    def toggle_shuffle(self):
        self.render_question()
        self.manual_save()

    def render_question(self):
        q = self.current
        uid = q["uid"]
        if self.mock_clock and not self.reviewing:
            self.mock_clock.enter(q["section"])
        locked = self.is_locked(q)
        testing = self.mock_clock is not None and not self.reviewing
        subjective = q.get("qtype") in {"essay", "translation"}
        self.question_title.setText(f"{section_title(q)} · 第 {q.get('q_no', '—')} 题")
        if subjective:
            self.raw_stem = (
                "请根据左侧中文材料完成英文翻译，草稿会自动保存。"
                if q.get("qtype") == "translation"
                else "请根据左侧写作要求完成作文，草稿会自动保存。"
            )
        else:
            raw_stem = (
                q.get("stem")
                or q.get("preview")
                or ("请听录音并选择答案。" if q["section"] == "listening" else "请根据左侧材料作答。")
            )
            self.raw_stem = join_pdf_lines(raw_stem)
        self._set_verdict("")
        self.custom_audio.setVisible(bool((self.material_data.get("content") or {}).get("audio_url")))
        self.refresh_redo_feedback()
        info = {}
        if self.reviewing:
            info = ((self.session.get("result") or {}).get("detail") or {}).get(uid, {})
            verdict = {"correct": "✓ 答对", "wrong": "✗ 答错", "unanswered": "未作答", "no_key": "无参考答案"}
            if info:
                state = info.get("verdict") if info.get("verdict") in ("correct", "wrong") else ""
                self._set_verdict(f"{verdict.get(info.get('verdict'), '参考')} · 你的作答 {info.get('choice') or '—'} · 参考答案 {info.get('answer') or '—'}", state)
        self.draft.blockSignals(True)
        text = self.answers.get(uid) or ""
        if subjective:
            task = self.composition_task()
            if not self.reviewing and not testing:
                saved = self.composition_record(task)
                if saved["updated_at"] and saved["draft"] != text:
                    text = saved["draft"]
                    self.set_answer(uid, text)
            self.render_composition(task, testing or locked)
        self.draft.setPlainText(text)
        self.apply_reading_scale()
        self.draft.setReadOnly(self.reviewing or locked)
        self.draft.blockSignals(False)
        self.draft.setVisible(subjective)
        self.workshop.setVisible(subjective)
        if subjective:
            self.refresh_word_count(task)
        self.choice_layout.setStretch(3, 1 if subjective else 0)
        self.choice_layout.setStretch(5, 0 if subjective else 1)
        clear(self.options_body)
        if getattr(self, "group", None) is not None:
            self.group.deleteLater()
        self.group = QButtonGroup(self)
        options = self.display_options(q)
        self.shuffle.setVisible(q.get("qtype") == "mcq" and len(options) == 4
                                and {key for _, key, _ in options} == set("ABCD") and not self.reviewing)
        self.shuffle.setEnabled(not self.reviewing and not self.answers)
        self.unanswered_control.setEnabled(not self.reviewing and bool(self.unanswered()))
        ref_answer = info.get("answer") if self.reviewing else None
        chosen_answer = self.answers.get(uid)
        for caption, key, value in options:
            wrapper = AnswerChoice(caption, value)
            radio = wrapper.radio
            self.group.addButton(radio)
            radio.setChecked(key == chosen_answer)
            radio.setEnabled(not self.reviewing and not locked)
            radio.toggled.connect(lambda checked, k=key, question=uid: self.set_answer(question, k) if checked else None)
            if self.reviewing and ref_answer:
                if key == ref_answer:
                    wrapper.set_verdict("correct")
                elif key == chosen_answer:
                    wrapper.set_verdict("wrong")
            self.options_body.addWidget(wrapper)
        if not options and not subjective:
            self.options_body.addWidget(label("这道题暂无可选答案。", "Muted"))
        if self.reviewing:
            self.options_body.addWidget(video_button(self, self.app, lambda: {**self.paper, **self.current}))
            if info.get("verdict") == "wrong":
                self.options_body.addWidget(cause_button(self, self.app, uid))
        self.translation.setEnabled(self.reviewing)
        self.detail_button.setEnabled(not testing and (not self.listening or self.reviewing))
        if q["section"] == "listening":
            transcript, analysis = self.listening_references()
            has_reference = bool(transcript or analysis)
            if has_reference:
                self.ask.setText("AI 听力复盘")
                self.ask.setToolTip("结合当前篇的听力原文或本题解析复盘。")
            else:
                self.ask.setText("AI 解读选项" if self.reviewing else "AI 预读选项")
                self.ask.setToolTip("读懂各选项，找出听录音时要区分的关键词。")
            self.ask.setEnabled(not testing and (has_reference or bool(options)))
            self.ask_more.setVisible(bool(transcript))
        else:
            self.ask.setText("提交 AI 精批" if subjective else "AI 析错" if self.reviewing or self.is_wrong_redo else "问 AI")
            self.ask.setToolTip("")
            self.ask.setEnabled(not testing and (not subjective or bool(text.strip())))
            self.ask_more.show()
        self.clear_button.setVisible(not self.reviewing)
        self.ask_more.setEnabled(not testing)
        self.pdf_button.setEnabled(not testing)
        self.star.setEnabled(True)
        self.prev.setEnabled(self.navigation.currentRow() > 0)
        self.next.setEnabled(self.navigation.currentRow() < self.navigation.count() - 1)
        self.update_progress()
        self.render_material()
        key = q.get("paper_key", self.paper["paper_key"])
        if q["section"] == "listening":
            if key not in self.audio_paths:
                detail = self.api.request(f"papers/{key}")
                self.audio_paths[key] = detail["paper"].get("audio_path") or ""
            tracks = (self.material_data.get("content") or {}).get("audio_tracks") or []
            self.audio.select(key, tracks[0] if tracks else self.audio_paths.get(key, ""))
        else:
            self.audio.player.pause()
        self.audio_shelf.setVisible(q["section"] == "listening")
        self.dictation.setVisible(q["section"] == "listening" and not testing)
        self.dictation.setEnabled(bool(self.audio.asset and self.app.content.audio_available(self.audio.asset)))
        if getattr(self, "desk_mode", None) == "intensive":
            self._refresh_study_panel()

    def render_material(self):
        q = self.current
        allowed = self.reviewing and q["section"] not in {"listening", "translation", "writing"}
        self.structure.setVisible(allowed)
        self.blocks.setVisible(allowed)
        self.material_heading.setText("听力篇目" if q["section"] == "listening" else "原文与材料")
        set_reading_document(self.material, material_text(self.material_data, q["section"], self.reviewing and self.translation.isChecked()),
                             scale=self.reading_scale.currentData())
        self.apply_marks()
        self.image.setVisible(self.image_key() is not None)

    def listening_references(self):
        if not self.reviewing:
            return "", ""
        paper_key = self.current.get("paper_key") or self.paper["paper_key"]
        sections = (self.model.get("sections_by_paper") or {}).get(paper_key)
        if sections is None and paper_key == self.paper["paper_key"]:
            sections = self.model.get("sections")
        return question_listening_references(self.current, (sections or {}).get("listening") or {})

    def _question_context_draft(self, mode, allow_write=False):
        selected, sentence = selected_sentence(self.material.textCursor())
        question = self.current
        material, analysis = self.material.toPlainText(), ""
        stem = self.raw_stem
        if question["section"] == "listening":
            material, analysis = self.listening_references()
            stem = question.get("stem") or ""
            original = " ".join(material.split())
            if " ".join(selected.split()) not in original:
                selected = sentence = ""
            elif " ".join(sentence.split()) not in original:
                sentence = ""
        key = question.get("paper_key", self.paper["paper_key"])
        source = (self.model.get("papers_by_key") or {}).get(key, self.paper)
        options = self.display_options(question)
        choices = {opt_key: caption for caption, opt_key, _ in options}
        answer = self.answers.get(question["uid"])
        result = ((self.session.get("result") or {}).get("detail") or {}).get(question["uid"], {})
        redo_review = self.is_wrong_redo and bool(answer)
        if redo_review:
            ref_key = self.redo_keys.get(question["uid"])
        else:
            ref_key = (result.get("answer") or question.get("answer")) if self.reviewing else None
        return build_question_prompt(
            mode=mode,
            exam_name=EXAMS.get(exam_of({**source, "paper_key": key}), ""),
            paper_name=paper_title({**source, "paper_key": key}),
            section_name=section_title(question),
            q_no=str(question.get("q_no", "—")),
            qtype=question.get("qtype", ""),
            stem=stem,
            options=[(caption, text) for caption, _, text in options],
            user_answer=choices.get(answer, answer or ""),
            reference_answer=choices.get(ref_key, ref_key or ""),
            draft_text=self.draft.toPlainText(),
            selected=selected,
            sentence=sentence,
            material=material,
            reference_analysis=analysis,
            reviewing=self.reviewing or redo_review,
            allow_write=allow_write,
        )

    def _paper_thread(self):
        key = self.current.get("paper_key", self.paper["paper_key"])
        source = (self.model.get("papers_by_key") or {}).get(key, self.paper)
        return paper_thread_info({**source, "paper_key": key})

    def ask_assistant_mode(self, mode, *, read_records=False, allow_write=False):
        if self.mock_clock and not self.reviewing:
            return
        if self.current["section"] == "listening" and mode != "listening_preview":
            transcript, analysis = self.listening_references()
            if not (transcript or (mode == "listening_review" and analysis)):
                return
        if mode == "composition" and self.current.get("qtype") in {"essay", "translation"}:
            self.grade_composition()
            return
        draft = self._question_context_draft(mode, allow_write=allow_write)
        tid, ttitle = self._paper_thread()
        self.app.show_assistant(
            draft[:24000],
            self,
            task=mode,
            read_records=read_records,
            allow_write=allow_write,
            thread_id=tid,
            thread_title=ttitle,
        )

    def _populate_ai_menu(self):
        self.ask_menu.clear()
        subjective = self.current.get("qtype") in {"essay", "translation"}
        if self.current["section"] == "listening":
            if not self.listening_references()[0]:
                return
            groups = (
                ("长难句拆解", "sentence", False, False),
                ("提炼高频词入词本", "keywords", False, True),
                ("错题归因诊断", "diagnosis", True, False),
            )
        elif subjective:
            groups = (
                ("评分与高分润色", "polish", False, False),
                ("长难句拆解", "sentence", False, False),
                ("提炼亮点词入词本", "keywords", False, True),
            )
        elif self.reviewing:
            groups = (
                ("长难句拆解", "sentence", False, False),
                ("划词精讲", "vocabulary", False, False),
                ("提炼高频词入词本", "keywords", False, True),
                ("错题归因诊断", "diagnosis", True, False),
            )
        else:
            groups = (
                ("逐项精讲", "options", False, False),
                ("长难句拆解", "sentence", False, False),
                ("提炼高频词入词本", "keywords", False, True),
                ("错题归因诊断", "diagnosis", True, False),
            )
        for caption, mode, read_records, allow_write in groups:
            action = self.ask_menu.addAction(caption)
            action.triggered.connect(
                lambda _=False, m=mode, r=read_records, w=allow_write:
                self.ask_assistant_mode(m, read_records=r, allow_write=w)
            )

    def ask_assistant(self):
        question = self.current
        if question["section"] == "listening":
            mode = "listening_review" if any(self.listening_references()) else "listening_preview"
        else:
            selected, _ = selected_sentence(self.material.textCursor())
            if question.get("qtype") in {"essay", "translation"}:
                mode = "composition"
            elif self.reviewing or self.is_wrong_redo:
                mode = "options"
            elif selected:
                mode = "vocabulary" if len(re.findall(r"[A-Za-z]+", selected)) <= 4 and len(selected) <= 90 else "sentence"
            else:
                mode = "hint"
        self.ask_assistant_mode(mode)

    def open_dictation(self):
        if not self.audio.asset or (self.mock_clock and not self.reviewing):
            return
        self.audio.player.pause()
        original = self.current
        key = original.get("paper_key", self.paper["paper_key"])
        _, position = self.audio.snapshot()
        source = self.material_data
        text = material_text(source, "listening", True)
        group = original.get("group_key") or "listening"
        dialog = DictationDialog(self, Audio(self.app.content), key, self.audio.asset, round(position * 1000),
                                 f"{key}:{group}", text, self.capture_context)
        dialog.exec()

    def set_answer(self, uid, value):
        if self.reviewing or self.current["uid"] != uid or self.is_locked(self.current):
            return
        if value:
            self.answers[uid] = value
            self.cleared_answers.discard(uid)
        else:
            self.answers.pop(uid, None)
            self.cleared_answers.add(uid)
        self.updated = True
        current_item = self.navigation.currentItem()
        if current_item:
            current_item.setText(self.nav_text(self.selected))
            self._style_nav_item(current_item, self.selected)
        self.update_progress()
        self.shuffle.setEnabled(not self.answers)
        self.unanswered_control.setEnabled(bool(self.unanswered()))
        self.status.setText(f"已作答 {len(self.answers)} / {len(self.questions)} · 待自动保存")
        self.refresh_redo_feedback()

    def refresh_redo_feedback(self):
        self.redo_mastery.hide()
        if not self.is_wrong_redo or self.reviewing:
            return
        uid = self.current["uid"]
        choice = self.answers.get(uid)
        if not choice or not self.current.get("has_answer"):
            self._set_verdict("")
            return
        if uid not in self.redo_keys:
            try:
                self.redo_keys[uid] = self.api.request(f"questions/{uid}").get("answer")
            except RuntimeError:
                return
        answer = self.redo_keys[uid]
        if answer:
            ok = choice == answer
            self._set_verdict("回答正确" if ok else f"回答有误 · 正确答案 {answer}", "correct" if ok else "wrong")
            self.redo_mastery.setVisible(ok)

    def mark_redone(self):
        uid = self.current["uid"]
        if self.answers.get(uid) and self.answers[uid] == self.redo_keys.get(uid):
            try:
                set_review_mastery(self.app, uid, True)
            except (OSError, RuntimeError, ValueError) as error:
                self.status.setText(str(error))
                return
            self.redo_mastery.hide()
            self.status.setText("已标记为掌握")

    def open_custom_audio(self):
        url = (self.material_data.get("content") or {}).get("audio_url")
        if url:
            self.app.study_action(lambda: open_url(url))

    def update_draft(self):
        if self.reviewing or self.is_locked(self.current):
            return
        text = self.draft.toPlainText()
        self.set_answer(self.current["uid"], text)
        task = self.composition_task()
        self.refresh_word_count(task)
        self.ask.setEnabled(bool(text.strip()) and not self.mock_clock)
        self.remember_composition(task, draft=text, ai_feedback="")

    def composition_task(self):
        question = self.current
        kind = "translation" if question["qtype"] == "translation" else "writing"
        material = self.material_data
        content = material.get("content") or {}
        imported = content.get("workshop_task")
        if imported:
            return imported
        source = self._composition_paper()
        minimum, maximum = {"cet4": (120, 180), "cet6": (150, 200)}.get(source["exam"], (None, None))
        if source["exam"] == "kaoyan" and kind == "writing":
            # The paper parser separates Part A (application writing) and Part B.
            minimum, maximum = (90, 110) if question["q_no"] in (46, 51) else (160, 200)
        return {
            "uid": question["uid"], "q_no": question["q_no"], "type": kind,
            "prompt": material_text(material, question["section"]),
            "min_words": minimum if kind == "writing" else None,
            "max_words": maximum if kind == "writing" else None,
            "reference": block_text(content.get("model_essay") or content.get("reference_translation")
                                    or content.get("reference_sentences") or content.get("reference_paragraphs")),
        }

    def _composition_paper(self):
        key = self.current.get("paper_key", self.paper["paper_key"])
        paper = (self.model.get("papers_by_key") or {}).get(key, self.paper)
        content = self.material_data.get("content") or {}
        return {"paper_key": key, "title": paper_title(paper), "exam": content.get("workshop_level") or exam_of(paper)}

    def composition_record(self, task, paper=None):
        paper = paper or self._composition_paper()
        key = (paper["paper_key"], task["uid"])
        pending = self.pending_compositions.get(key)
        if pending is not None:
            return pending
        records = loaded_web_records(self.app)["compositions"]
        return next((row for row in records if (row["paper_key"], row["uid"]) == key), {
            "paper_key": key[0], "uid": key[1], "type": task["type"],
            "draft": self.answers.get(self.current["uid"]) or "", "rubric_checks": [], "ai_feedback": "", "updated_at": 0,
        })

    def remember_composition(self, task, paper=None, **changes):
        paper = paper or self._composition_paper()
        record = self.composition_record(task, paper)
        record = {**record, **changes, "updated_at": max(time.time(), record["updated_at"] + 0.001)}
        self.pending_compositions[(record["paper_key"], record["uid"])] = record

    def save_compositions(self):
        if self.pending_compositions:
            records = merge_web_records(loaded_web_records(self.app), {"compositions": list(self.pending_compositions.values())})
            write_json(web_records_path(self.app), records)
            self.pending_compositions.clear()

    def render_composition(self, task, testing):
        clear(self.rubric_layout)
        criteria = task_rubric(task)
        saved = self.composition_record(task)
        checks = [QCheckBox(text) for text in criteria]
        def save_checks():
            values = [i for i, item in enumerate(checks) if item.isChecked()]
            record = self._display_composition(task)
            self.remember_composition(task, rubric_checks=values, draft=record["draft"], ai_feedback=record["ai_feedback"])
            self.action(self.save_compositions)

        for index, check in enumerate(checks):
            check.setChecked(index in saved["rubric_checks"])
            check.setEnabled(not testing)
            self.rubric_layout.addWidget(check)
            check.toggled.connect(save_checks)
        self.compare_draft.setEnabled(not testing)
        self.export_draft.setEnabled(not testing)
        self.finish_draft.setVisible(not testing)

    def refresh_word_count(self, task):
        count = word_counts(self.draft.toPlainText())
        minimum, maximum = task.get("min_words"), task.get("max_words")
        words = count["words"]
        text = f"{words} 词"
        if task["type"] == "translation":
            text += f" · {count['characters']} 字符"
        if minimum or maximum:
            target = f"{minimum}–{maximum}" if minimum and maximum else f"至少 {minimum}" if minimum else f"至多 {maximum}"
            verdict = "超出上限" if maximum and words > maximum else "未达下限" if minimum and words < minimum else "已达标"
            text += f" · 推荐 {target} 词 · {verdict}"
        self.word_count.setText(text)
        self.finish_draft.setEnabled(bool(self.draft.toPlainText().strip()))

    def _display_composition(self, task):
        record = self.composition_record(task)
        draft = self.draft.toPlainText()
        return {**record, "draft": draft, "ai_feedback": record["ai_feedback"] if draft == record["draft"] else ""}

    def finish_composition(self):
        task = self.composition_task()
        record = self._display_composition(task)
        self.remember_composition(task, draft=record["draft"], ai_feedback=record["ai_feedback"], completed_at=time.time())
        if self.action(self.save_compositions):
            self.status.setText("已完成本篇练习")

    def grade_composition(self):
        text = self.draft.toPlainText()
        if not text.strip():
            return
        task, paper = self.composition_task(), self._composition_paper()
        draft = build_question_prompt(
            mode="composition", exam_name=EXAMS.get(paper["exam"], ""), paper_name=paper["title"],
            section_name=section_title(self.current), q_no=str(task["q_no"]), qtype=self.current["qtype"],
            draft_text=text,
            material=task["prompt"] + "\n\n【评分要点】\n" + "\n".join(task_rubric(task))
            + ("\n\n【参考范文或译文】\n" + task["reference"] if task.get("reference") else ""),
            reviewing=self.reviewing,
        )
        tid, title = self._paper_thread()
        record = self._display_composition(task)
        self.remember_composition(task, paper, draft=text, ai_feedback=record["ai_feedback"])
        if not self.action(self.save_compositions):
            return

        def store_feedback(reply):
            if self.composition_record(task, paper)["draft"] == text:
                self.remember_composition(task, paper, ai_feedback=reply, completed_at=time.time())
                self.save_compositions()

        self.app.show_assistant(draft, self, task="composition", thread_id=tid, thread_title=title,
                                exam_name=EXAMS.get(paper["exam"], ""), on_reply=store_feedback, auto_send=True)

    def show_comparison(self):
        task = self.composition_task()
        record = self._display_composition(task)
        dialog = QDialog(self)
        dialog.setWindowTitle("写作与翻译 · 参考与精批")
        dialog.resize(900, 580)
        layout = QVBoxLayout(dialog)
        columns = QHBoxLayout()
        for title, value in (("我的作答", record["draft"]),
                             ("参考与精批", "\n\n".join(filter(None, (task.get("reference"), record["ai_feedback"]))))):
            column = QVBoxLayout()
            column.addWidget(label(title, "Heading"))
            view = reader()
            view.setPlainText(value)
            column.addWidget(view, 1)
            columns.addLayout(column, 1)
        layout.addLayout(columns, 1)
        layout.addLayout(toolbar(None, button("关闭", dialog.accept)))
        dialog.exec()

    def export_composition(self):
        task = self.composition_task()
        text = composition_export(self._composition_paper(), task, self._display_composition(task))
        path, _ = QFileDialog.getSaveFileName(self, "归档习作", "verba-composition.md", "Markdown (*.md)")
        if path:
            self.action(lambda: Path(path).write_text(text, encoding="utf-8"))

    def clear_answer(self):
        if not self.reviewing:
            if self.current.get("qtype") in {"essay", "translation"}:
                self.draft.clear()
            else:
                self.set_answer(self.current["uid"], "")
            self.render_question()

    def tick(self):
        if self.mock_clock and not self.reviewing:
            remaining = self.mock_clock.remaining(self.current["section"])
            self.timer_control.setText(f"本区剩余 · {clock(remaining)}")
            if remaining == 0:
                self.audio.player.pause()
                next_question = next((i for i, q in enumerate(self.questions) if not self.is_locked(q)), None)
                if next_question is not None:
                    self.goto(next_question)
                    self.status.setText("上一分区已到时，已切换到尚有时间的分区。")
                else:
                    self.timer.stop()
                    self.action(self.submit_now)
            return
        elapsed = clock(self.elapsed_seconds())
        caption = "已用" if self.reviewing else "继续计时" if self.started is None else "暂停计时"
        self.timer_control.setText(f"{caption} · {elapsed}")

    def elapsed_seconds(self):
        running = 0 if self.reviewing or self.started is None else time.monotonic() - self.started
        return int(self.elapsed + running)

    def toggle_timer(self):
        if self.reviewing or self.mock_clock:
            return
        if self.started is None:
            self.started = time.monotonic()
        else:
            self.elapsed += time.monotonic() - self.started
            self.started = None
        self.tick()
        self.manual_save()

    def flush(self):
        self.save_compositions()
        if self.reviewing:
            return
        paper, position = self.audio.snapshot()
        payload = {
            "answers": {**self.answers, **dict.fromkeys(self.cleared_answers)}, "current_uid": self.current["uid"],
            "elapsed_sec": self.elapsed_seconds(), "timer_paused": self.started is None,
            "shuffle_choices": self.shuffle.isChecked(),
            "audio_pos": position, "audio_paper_key": paper or None,
        }
        if self.mock_clock:
            payload["mock_elapsed"] = self.mock_clock.snapshot()
        self.api.request(f"sessions/{self.sid}", "PUT", data=payload)
        self.cleared_answers.clear()
        self.updated = False
        self.status.setText(f"已作答 {len(self.answers)} / {len(self.questions)} · 已保存")

    def action(self, work):
        try:
            work()
            return True
        except Exception as error:
            QMessageBox.warning(self, "练习工作台", str(error))
            return False

    def manual_save(self):
        self.action(self.flush)

    def autosave(self):
        if not self.reviewing:
            try:
                self.flush()
            except Exception as error:
                self.status.setText("暂未保存 · " + str(error))

    def submit(self):
        if self.reviewing:
            return
        pending = self.unanswered()
        if pending:
            prompt = QMessageBox(QMessageBox.Icon.Question, "交卷", f"还有 {len(pending)} 道可判分的客观题未答。", parent=self)
            locate = prompt.addButton("去补答", QMessageBox.ButtonRole.ActionRole)
            submit = prompt.addButton("仍然交卷", QMessageBox.ButtonRole.AcceptRole)
            prompt.addButton(QMessageBox.StandardButton.Cancel)
            prompt.setDefaultButton(locate)
            prompt.exec()
            if prompt.clickedButton() == locate:
                self.goto_unanswered()
            if prompt.clickedButton() != submit:
                return
        elif not choose(self, f"已作答 {len(self.answers)} / {len(self.questions)}。确认交卷？", "交卷"):
            return
        self.action(self.submit_now)

    def submit_now(self):
        self.flush()
        reply = self.api.request(f"sessions/{self.sid}/submit", "POST")
        self.reviewing = True
        self.session["result"] = reply["result"]
        self.render_result()
        self.model = self.api.request(f"sessions/{self.sid}")
        self.session = self.model["session"]
        self.questions = self.model["questions"]
        self.elapsed = self.session.get("elapsed_sec") or 0
        self.refresh_nav()
        self.tick()

    def render_result(self):
        self.submit_button.setEnabled(not self.reviewing)
        self.save_button.setEnabled(not self.reviewing)
        self.timer_control.setEnabled(not self.reviewing and not self.mock_clock)
        self.mock_report.setVisible(bool(self.mock_clock and self.reviewing))
        result = self.session.get("result") or {}
        self.result.setVisible(bool(result))
        if not result:
            return
        accuracy = result.get("accuracy")
        info = f"正确 {result.get('correct', 0)}   错误 {result.get('wrong', 0)}   未答 {result.get('unanswered', 0)}"
        if accuracy is not None:
            info += f"   客观题正确率 {accuracy:.1%}"
        if self.is_wrong_redo:
            total = sum(result.get(key, 0) for key in ("correct", "wrong", "unanswered"))
            if total:
                info += f"   本轮攻克率 {result['correct'] / total:.1%}"
        score = result.get("score") or {}
        if score.get("total"):
            info += f"   参考分 {score.get('earned')} / {score['total']}"
        self.result.setText(info)
        note = result.get("note") or "本次练习已经交卷，点击题目可以复盘。"
        self.status.setText(note + (" 复盘使用原卷选项标号。" if self.shuffle.isChecked() else ""))

    def show_mock_report(self):
        MockReport(self, self.app.content.profile, self.session, self.questions).exec()

    def details(self):
        if not self.reviewing and not choose(self, "打开解析会标记此题为已查看参考答案。继续？"):
            return
        def show():
            uid = self.current["uid"]
            if not self.reviewing:
                self.api.request(f"sessions/{self.sid}/reveal", "POST", data={"uid": uid})
            item = self.api.request(f"questions/{uid}", params={"session": self.sid})
            result = ((self.session.get("result") or {}).get("detail") or {}).get(uid, {})
            item["wrong"] = self.reviewing and result.get("verdict") == "wrong"
            QuestionDetail(self, self.api, item, assistant=self.app.show_assistant,
                           video_window=self.app if self.reviewing else None).exec()
        self.action(show)

    def favorite(self):
        def change():
            uid = self.current["uid"]
            item = self.api.request(f"questions/{uid}", params={"session": self.sid})
            found = bool(item.get("favorite"))
            self.api.request(f"favorites/{uid}", "DELETE" if found else "POST")
            self.status.setText("已取消收藏。" if found else "已加入收藏，可在复习空间查看。")
        self.action(change)

    def selection(self):
        return self.material.textCursor().selectedText().replace("\u2029", "\n").strip()

    def mark(self):
        cursor = self.material.textCursor()
        text = cursor.selectedText().replace("\u2029", "\n")
        if not text.strip() or len(text) > 500:
            self.status.setText("请选择需要标记的原文，最多 500 字。")
            return
        q = self.current
        def add():
            self.api.request("marks", "POST", data={
                "id": str(uuid4()), "paper_key": q.get("paper_key", self.paper["paper_key"]), "section": q["section"],
                "passage_index": int(q.get("q_no") or 0), "start_offset": cursor.selectionStart(),
                "end_offset": cursor.selectionEnd(), "text": text, "created_at": datetime.now().isoformat(),
            })
            self.apply_marks()
            self.status.setText("已保存标记，可在复习空间管理。")
        self.action(add)

    def apply_marks(self):
        q = self.current
        marks = self.api.request("marks", params={"paper_key": q.get("paper_key", self.paper["paper_key"]), "section": q["section"]})["marks"]
        selections = []
        for entry in marks:
            if entry["end_offset"] >= self.material.document().characterCount():
                continue
            cursor = self.material.textCursor()
            cursor.setPosition(entry["start_offset"])
            cursor.setPosition(entry["end_offset"], QTextCursor.MoveMode.KeepAnchor)
            if cursor.selectedText().replace("\u2029", "\n") == entry["text"]:
                colors = theme_colors(bool(QApplication.instance().property("cetDarkTheme")))
                selection = QTextEdit.ExtraSelection()
                selection.cursor = cursor
                theme = QTextCharFormat()
                theme.setBackground(QBrush(QColor(colors["mark_bg"])))
                theme.setForeground(QBrush(QColor(colors["mark_ink"])))
                selection.format = theme
                selections.append(selection)
        if self.reviewing and not self.structure.isHidden() and self.structure.isChecked():
            structure_selections(self.material, selections)
        enabled = self.reviewing and not self.blocks.isHidden() and self.blocks.isChecked()
        source = (self.model.get("papers_by_key") or {}).get(q.get("paper_key"), self.paper)
        exam = exam_of(source)
        self.block_layer.paint(selections, enabled, exam if exam in ("cet4", "cet6", "kaoyan") else None)

    def block_context(self):
        q = self.current
        key = q.get("paper_key", self.paper["paper_key"])
        source = (self.model.get("papers_by_key") or {}).get(key, self.paper)
        return dict(uid=q["uid"], paper_key=key, section=q["section"],
                    title=f"{paper_title(source)} · 第 {q.get('q_no', '—')} 题")

    def add_word(self):
        position = self.audio.snapshot()[1] if self.current["section"] == "listening" and self.audio.asset else None
        try:
            self.status.setText(self.capture_context(self.material.textCursor(), position))
        except (OSError, ValueError) as error:
            self.status.setText(str(error))

    def capture_context(self, cursor, position=None):
        text, sentence = selected_sentence(cursor)
        if not 0 < len(text) <= 160 or not re.search("[A-Za-z]", text):
            raise ValueError("请先选择一个英文单词或短语。")
        q = self.current
        key = q.get("paper_key", self.paper["paper_key"])
        source = (self.model.get("papers_by_key") or {}).get(key, self.paper)
        context = {"uid": q["uid"], "paper_key": key, "section": q["section"], "sentence": sentence,
                   "title": f"{paper_title(source)} · 第 {q.get('q_no', '—')} 题"}
        if position is not None:
            context["audio_pos"] = position
        added = self.app.book.merge([{"term": text, "contexts": [context]}])
        return "已加入带真题例句的词卡。" if added else "已将例句保存到已有词卡。"

    def image_keys(self):
        images = (self.material_data.get("content") or {}).get("images") or []
        for image in images:
            path = image if isinstance(image, str) else image.get("src", image.get("path", ""))
            key = str(path).lstrip("/")
            if key.startswith("kaoyan-assets/") and key in self.app.content.manifest["bank"]:
                yield key
            elif self.app.content.esq_asset(key):
                yield key

    def image_key(self):
        return next(self.image_keys(), None)

    def show_image(self):
        images = list(self.image_keys())
        key = images[0] if images else None
        if not key or self.image_job:
            return
        if len(images) > 1:
            options = {f"题图 {i + 1}": item for i, item in enumerate(images)}
            selection, confirmed = QInputDialog.getItem(self, "查看题图", "选择要查看的题图", list(options), 0, False)
            if not confirmed:
                return
            key = options[selection]
        self.status.setText("正在加载原卷题图…")
        job = self.image_job = Job(lambda status, stop: self.app.content.esq_asset(key) or
                                   self.app.content.fetch("bank", key, status, stop))
        def show(path):
            self.image_job = None
            if not self.isVisible():
                return
            dialog = QDialog(self)
            dialog.setWindowTitle("原卷题图")
            dialog.resize(900, 640)
            layout = QVBoxLayout(dialog)
            picture = QLabel()
            image = QPixmap(str(path))
            picture.setPixmap(image if image.width() <= 840 else image.scaledToWidth(840, Qt.TransformationMode.SmoothTransformation))
            scroll = QScrollArea()
            scroll.setWidget(picture)
            layout.addWidget(scroll)
            dialog.exec()
            self.status.setText("原卷题图已缓存。")
        def failed(message):
            self.image_job = None
            self.status.setText(message)
        job.signals.succeeded.connect(show, Qt.ConnectionType.QueuedConnection)
        job.signals.failed.connect(failed, Qt.ConnectionType.QueuedConnection)
        QThreadPool.globalInstance().start(job)

    def show_pdf(self):
        from ui import opened_file
        key = self.current.get("paper_key", self.paper["paper_key"])
        item = self.api.request(f"papers/{key}")
        collection = (self.model.get("pdfs_by_paper") or {}).get(key) or []
        links = {row.get("label", f"原卷 {i+1}") + f" · {i+1}": row.get("url")
                 for i, row in enumerate(collection) if isinstance(row, dict) and row.get("url")}
        folder = self.app.prefs.get("pdf_folder")
        if folder:
            parent = Path(folder).resolve()
            for name in item.get("raw_pdfs") or []:
                file = (parent / str(name)).resolve()
                if file.is_relative_to(parent) and file.is_file():
                    links[file.name] = file
        if not links:
            QMessageBox.information(self, "原卷 PDF", "本套暂无可打开的 PDF。可在设置中指向已下载的原卷目录。")
        else:
            choice, accepted = QInputDialog.getItem(self, "原卷 PDF", "选择资料", list(links), 0, False)
            if accepted:
                target = links[choice]
                opened_file(target) if isinstance(target, Path) else open_url(target)

    def closeEvent(self, event):
        if not self.reviewing:
            try:
                self.flush()
            except Exception as error:
                if not choose(self, f"保存失败。{error}\n仍要关闭练习吗？"):
                    event.ignore()
                    return
        self.timer.stop()
        self.auto.stop()
        self.audio.close_media()
        if self.image_job:
            self.image_job.stop.set()
        if isinstance(getattr(self.app, "prefs", None), dict):
            self.app.prefs["practice_size"] = [self.width(), self.height()]
            sizes = self.columns.sizes()
            if len(sizes) == 3 and sum(sizes) > 100 and not self.zen:
                self.app.prefs.setdefault("practice_splitters", {})[self._splitter_key()] = sizes
            self.app.save_prefs()
        event.accept()
