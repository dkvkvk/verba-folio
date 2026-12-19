"""Isolated native exam. The question endpoint with solutions is queried only after submission."""
from collections import defaultdict
from math import ceil
from pathlib import Path
import time

from PySide6.QtCore import Qt, QThreadPool, QTimer, QUrl
from PySide6.QtGui import QPixmap
from PySide6.QtMultimedia import QAudioOutput, QMediaPlayer
from PySide6.QtWidgets import (QDialog, QFileDialog, QGridLayout, QListWidget, QMessageBox,
                               QPlainTextEdit, QSpinBox, QSplitter, QVBoxLayout, QWidget)

from cloud_sync import loaded_web_records, merge_web_records, web_records_path
from exam_kit import DIMENSIONS, ExamClock, breakdown, complete, objective, stages, total
from runtime import ASSETS, exam_of, paper_title, read_json, write_json
from sprint_widgets import load_question
from ui import ChoiceBox, Job, button, choose, fit_dialog, label, material_for, material_text, question_options, scroll_body, toolbar, wrap_list
from video_dialog import video_button


def minutes(seconds):
    return "%02d:%02d" % divmod(int(seconds), 60)


def figure_keys(task, material, bank):
    """Only local manifest entries, never a URL from a paper or a backup."""
    sources = [*task.get("images", []), *((material.get("content") or {}).get("images") or [])]
    result = []
    for image in sources:
        source = (image.get("src") or image.get("path")) if isinstance(image, dict) else image
        if not isinstance(source, str):
            continue
        key = "kaoyan-assets/" + Path(source.replace("\\", "/")).name
        if key in bank and key not in result:
            result.append(key)
    return result


def writing_tasks(key):
    return {t["uid"]: t for t in read_json(ASSETS / "writing-tasks.json", []) if t["paper_key"] == key}


def missing_figures(content, data):
    tasks = writing_tasks(data["paper"]["paper_key"])
    bank = content.manifest["bank"]
    keys = dict.fromkeys(key for q in data["questions"] for key in
                         figure_keys(tasks.get(q["uid"], {}), material_for(data, q), bank))
    missing = []
    for key in keys:
        path = content._target("bank", key)
        if not path.is_file() or path.stat().st_size != bank[key]["bytes"]:
            missing.append(key)
    return missing


class FigurePreparation(QDialog):
    """Populate the ordinary cache before starting the exam clock."""
    def __init__(self, window, keys):
        super().__init__(window)
        self.setWindowTitle("准备模考题图")
        body = QVBoxLayout(self)
        self.message = label("正在缓存本卷题图，尚未开始计时…")
        body.addWidget(self.message)
        self.cancel = button("取消", self.reject)
        body.addWidget(self.cancel)
        content = window.content

        def prepare(progress, stop):
            for key in keys:
                if stop.is_set():
                    return
                content.fetch("bank", key, progress, stop)

        self.job = Job(prepare)
        self.job.signals.succeeded.connect(self.accept, Qt.ConnectionType.QueuedConnection)
        self.job.signals.failed.connect(self.failed, Qt.ConnectionType.QueuedConnection)
        self.finished.connect(lambda _: self.job.stop.set())
        QThreadPool.globalInstance().start(self.job)

    def failed(self, error):
        self.message.setText(f"未能缓存题图。{error} 请检查本地题库压缩包或网络后再试。")
        self.cancel.setText("返回试卷库")


def open_exam(window, key=None):
    path = window.content.profile / "exam-checkpoint.json"
    saved = read_json(path, None)
    if saved:
        key = saved["paper_key"]
    if not key or not window.api.client:
        return
    data = window.api.request(f"papers/{key}")
    exam = exam_of(data["paper"])
    if exam not in ("cet4", "cet6", "kaoyan") or not complete(exam, data["questions"]) or any(
            not q.get("has_answer") or not question_options(q, material_for(data, q))
            for q in data["questions"] if q["section"] not in ("writing", "translation")):
        QMessageBox.information(window, "全真模考", "本卷未收录全部题型。请选择完整卷，或使用自由研习。")
        return
    if not saved:
        missing = missing_figures(window.content, data)
        if missing:
            if not choose(window, f"需先缓存 {len(missing)} 张题图。将优先读取本地题库包，缺少时从题库来源下载。继续？", "全真模考"):
                return
            prep = FigurePreparation(window, missing)
            ready = prep.exec()
            prep.deleteLater()
            if not ready or missing_figures(window.content, data):
                return
        plan = " · ".join(f"{name} {t//60} 分钟" for name, t in stages(exam))
        note = "请先缓存听力或准备本地音频，播放仅限一次。" if exam != "kaoyan" else data["paper"].get("coverage_note") or ""
        if not choose(window, f"{paper_title(data['paper'])}\n{plan}\n{note}\n中途退出仍计时。确认开始？", "全真模考"):
            return
    room = ExamRoom(window, data, path, saved)
    window.exam_active = True
    try:
        room.exec()
    finally:
        window.exam_active = False
        room.deleteLater()
    if room.interrupted:
        window.close()
        return
    if room.report:
        show_report(window, room.report, room.graded)
    window.go(window.current)


class ExamRoom(QDialog):
    def __init__(self, window, data, path, saved=None):
        super().__init__(window)
        self.app, self.data, self.path = window, data, path
        self.paper = data["paper"]
        self.clock = ExamClock(exam_of(self.paper), self.paper["paper_key"], saved)
        self.state = self.clock.state
        self.report = self.graded = None
        self.interrupted = False
        self.player = self.output = None
        self.setWindowTitle("全真模考 · " + paper_title(self.paper))
        fit_dialog(self, 1120, 760)
        layout = QVBoxLayout(self)
        layout.setContentsMargins(16, 14, 16, 16)
        layout.setSpacing(10)
        self.remaining = label("", "Heading")
        self.warning = label("", "Muted")
        self.next = button("提前进入下一阶段", self.early, "Primary")
        self.next.setAutoDefault(False)
        self.parts = ChoiceBox()
        self.parts.setAccessibleName("阶段内题型")
        self.parts.currentIndexChanged.connect(self.select_part)
        layout.addLayout(toolbar(self.remaining, None, self.parts, self.next))
        layout.addWidget(self.warning)
        self.play = button("播放听力 · 仅一次", self.listen)
        layout.addWidget(self.play)
        split = QSplitter()
        split.setChildrenCollapsible(False)
        layout.addWidget(split, 1)
        self.listing = QListWidget()
        self.listing.setMaximumWidth(165)
        self.listing.currentRowChanged.connect(self.select_question)
        split.addWidget(self.listing)
        self.scroll, self.material = scroll_body()
        self.material.setContentsMargins(14, 10, 14, 14)
        split.addWidget(self.scroll)
        self.panel = QWidget()
        body = QVBoxLayout(self.panel)
        self.stem = label("", "Heading")
        body.addWidget(self.stem)
        self.options = QListWidget()
        self.options.itemClicked.connect(self.choose)
        self.options.itemActivated.connect(self.choose)
        wrap_list(self.options)
        body.addWidget(self.options)
        self.editor = QPlainTextEdit()
        self.editor.setPlaceholderText("请输入写作或翻译内容")
        self.editor.textChanged.connect(self.edit)
        body.addWidget(self.editor)
        body.addLayout(toolbar(button("上一题", lambda: self.step(-1)), None, button("下一题", lambda: self.step(1))))
        split.addWidget(self.panel)
        split.setSizes([145, 475, 475])
        self.tasks = writing_tasks(self.state["paper_key"])
        self.timer = QTimer(self, interval=400)
        self.timer.timeout.connect(self.tick)
        self.phase = -1
        self.current = None
        self.persist()
        self.initial_tick = QTimer(self, interval=0, singleShot=True)
        self.initial_tick.timeout.connect(self.tick)

    def showEvent(self, event):
        super().showEvent(event)
        if not self.report and not self.interrupted:
            self.timer.start()
            self.initial_tick.start()

    def hideEvent(self, event):
        self.initial_tick.stop()
        self.timer.stop()
        if self.player:
            self.player.stop()
        super().hideEvent(event)

    def persist(self):
        try:
            write_json(self.path, self.state)
            return True
        except OSError:
            self.warning.setText("断点未保存，请检查磁盘空间。")
            return False

    def configure(self):
        if self.player:
            self.player.stop()
        self.phase = self.clock.phase
        self.next.setText("交卷" if self.phase == len(self.clock.plan)-1 else "提前进入下一阶段")
        self.play.setVisible(self.state["exam"] != "kaoyan" and self.phase == 1)
        self.play.setEnabled(not self.state["played"])
        if self.state["played"]:
            self.play.setText("已使用听力播放机会")
        self.groups = defaultdict(list)
        for q in self.data["questions"]:
            section = q["section"]
            if self.clock.allows(section):
                self.groups[section].append(q)
        self.parts.blockSignals(True)
        self.parts.clear()
        for key, rows in self.groups.items():
            self.parts.addItem(rows[0].get("section_cn") or key, key)
        self.parts.blockSignals(False)
        self.select_part()
        self.persist()

    def select_part(self, *_):
        self.current = None
        self.rows = self.groups[self.parts.currentData()]
        self.listing.clear()
        for q in self.rows:
            self.listing.addItem(self.caption(q))
        self.listing.setCurrentRow(0)

    def caption(self, q):
        uid = q["uid"]
        mark = self.state["answers"].get(uid) or ("已写" if self.state["drafts"].get(uid) else "—")
        return f"{q['q_no']} · {mark}"

    def step(self, delta):
        index = self.listing.currentRow() + delta
        if 0 <= index < len(self.rows):
            self.listing.setCurrentRow(index)

    def select_question(self, index):
        if index < 0:
            return
        while self.material.count():
            item = self.material.takeAt(0)
            if item.widget():
                item.widget().deleteLater()
        self.current = q = self.rows[index]
        section, uid = q["section"], q["uid"]
        mat = material_for(self.data, q)
        task = self.tasks.get(uid, {})
        subjective = section in ("writing", "translation")
        self.stem.setText(str(q["q_no"]) + " · " + (q.get("stem") or q["section_cn"]))
        self.material.addWidget(label(task.get("prompt") or material_text(mat, section)))
        for name in figure_keys(task, mat, self.app.content.manifest["bank"]):
            pix = QPixmap(str(self.app.content._target("bank", name)))
            figure = label("本地题图缺失，请检查题库缓存。")
            if not pix.isNull():
                figure.setPixmap(pix.scaledToWidth(min(405, pix.width()), Qt.TransformationMode.SmoothTransformation))
            self.material.addWidget(figure)
        self.material.addStretch()
        self.scroll.verticalScrollBar().setValue(0)
        self.editor.setVisible(subjective)
        self.editor.blockSignals(True)
        self.editor.setPlainText(self.state["drafts"].get(uid, ""))
        self.editor.blockSignals(False)
        self.options.setVisible(not subjective)
        self.options.clear()
        self.choices = question_options(q, mat)
        for i, (key, text) in enumerate(self.choices):
            self.options.addItem(f"{key}. {text}")
            if self.state["answers"].get(uid) == key:
                self.options.setCurrentRow(i)

    def update_response(self, field, value):
        if not self.current or self.clock.remaining(time.time()) <= 0:
            return
        self.state[field][self.current["uid"]] = value
        self.listing.currentItem().setText(self.caption(self.current))
        self.persist()

    def choose(self, item):
        self.update_response("answers", self.choices[self.options.row(item)][0])

    def edit(self):
        self.update_response("drafts", self.editor.toPlainText())

    def listen(self):
        tracks = [name for material in self.data["sections"].get("listening", {}).values()
                  for name in (material.get("content") or {}).get("audio_tracks", [])]
        sources = [self.paper.get("audio_path"), *tracks]
        source = next((path for name in sources if (path := self.app.content.audio_path(name))), None)
        if not source:
            source, _ = QFileDialog.getOpenFileName(self, "选择本卷听力录音", "", "音频 (*.mp3 *.m4a *.wav *.ogg)")
        if not source or not self.clock.consume(time.time()):
            return
        if not self.persist():
            self.state["played"] = False
            return
        self.play.setEnabled(False)
        self.play.setText("听力播放中 · 不可重播")
        self.player = QMediaPlayer(self)
        self.output = QAudioOutput(self)
        self.player.setAudioOutput(self.output)
        self.player.setSource(QUrl.fromLocalFile(str(source)))
        self.player.errorOccurred.connect(lambda *_: self.play.setText("音频读取失败，请检查本地文件"))
        self.player.mediaStatusChanged.connect(lambda status: self.play.setText("播放完毕") if
                                             status == QMediaPlayer.MediaStatus.EndOfMedia else None)
        self.player.play()

    def early(self):
        if self.clock.done:
            self.submit()
            return
        phase = self.phase
        if choose(self, "确认交卷？" if phase == len(self.clock.plan)-1 else "确认结束本阶段？进入下一阶段后无法返回。", "全真模考"):
            if phase == self.phase and not self.clock.done:
                self.clock.advance(time.time(), True)
                self.tick()

    def tick(self):
        now = time.time()
        self.clock.advance(now)
        if self.clock.done:
            self.timer.stop()
            self.panel.setEnabled(False)
            self.play.setEnabled(False)
            if self.player:
                self.player.stop()
            self.persist()
            self.submit()
            return
        if self.phase != self.clock.phase:
            self.configure()
        left = ceil(self.clock.remaining(now))
        self.remaining.setText(self.clock.plan[self.phase][0]+" · "+minutes(left))
        if left <= 300 and self.phase == len(self.clock.plan)-1:
            self.warning.setText("距交卷不足 5 分钟，请检查答题卡。")

    def submit(self):
        try:
            rows = grade_questions(self.app, self.data)
            result = {k:v for k,v in self.state.items() if k not in ("played", "since")}
            now = time.time()
            result.update(submitted_at=now, updated_at=now,
                          objective=objective(result["exam"], rows, result["answers"]))
            current = loaded_web_records(self.app)
            existing = next((r for r in current["examSims"] if r["id"] == result["id"]), None)
            if not existing:
                attempts, mastery = [], []
                for q in rows:
                    uid = q["uid"]
                    choice = result["answers"].get(uid, "")
                    right = choice == q["answer"]
                    attempts.append(dict(uid=uid, paper_key=result["paper_key"], q_no=q["q_no"], chosen=choice,
                                         answer=q["answer"], is_correct=int(right), sim_id=result["id"], submitted_at=now, round_finished=True))
                    if not right:
                        mastery.append(dict(uid=uid, resolved=False, updated_at=now))
                write_json(web_records_path(self.app), merge_web_records(current, dict(examSims=[result], attempts=attempts, mastery=mastery)))
            self.path.unlink(missing_ok=True)
            self.graded, self.report = rows, existing or result
            self.accept()
        except (RuntimeError, OSError, ValueError) as error:
            self.next.setText("重试交卷")
            QMessageBox.warning(self, "交卷未完成", f"请检查磁盘和题库后重试。\n{error}")

    def reject(self):
        # Closing only this modal would expose the answer key through the normal study workspace.
        if self.report or not choose(self, "保存断点并退出应用？重新打开将自动续考。计时继续，听力机会不会重置。", "全真模考"):
            return
        if not self.report and self.persist():
            self.interrupted = True
            super().reject()


def grade_questions(window, data):
    rows = []
    for q in data["questions"]:
        if q["section"] not in ("writing", "translation"):
            row = load_question(window, q["uid"])
            if not row or not row.get("answer"):
                raise ValueError("未能读取原题答案")
            rows.append(row)
    return rows


def show_report(window, record, rows=None):
    dialog = QDialog(window)
    dialog.setWindowTitle("全真模考成绩单")
    fit_dialog(dialog, 960, 720)
    layout = QVBoxLayout(dialog)
    layout.setContentsMargins(18, 16, 18, 16)
    score = label("", "Title")
    layout.addWidget(score)
    sections = label("")
    layout.addWidget(sections)
    timing = "　".join(f"{title} {minutes(sec)} / {minutes(limit)}" for (title, limit), sec in
                       zip(stages(record["exam"]), record.get("used", [])))
    layout.addWidget(label(record["paper_key"] + (" · 中途续考" if record.get("resumed") else "") +
                           "　实际用时 / 参考用时　" + timing, "Muted"))
    scroll, body = scroll_body()
    layout.addWidget(scroll)
    body.addWidget(label("按题型权重估算，非官方等值分。早年缺题卷仅统计已收录题目。", "Muted"))
    form = QWidget()
    grid = QGridLayout(form)
    for i, name in enumerate(DIMENSIONS):
        grid.addWidget(label(name), 0, i+1)
    scores = {}
    for i, (key, title) in enumerate((("writing","写作"), ("translation","翻译")), 1):
        grid.addWidget(label(title), i, 0)
        scores[key] = []
        for j, n in enumerate(record.get(key, [0]*5)):
            spin = QSpinBox()
            spin.setRange(0,3)
            spin.setValue(n)
            spin.setAccessibleName(title+" · "+DIMENSIONS[j])
            grid.addWidget(spin, i, j+1)
            scores[key].append(spin)
    body.addWidget(form)

    def refresh():
        total_label = "写译待自评" if "total" not in record else f"估算总分 {record['total']} / {100 if record['exam']=='kaoyan' else 710}"
        score.setText(f"客观题估算分 {record['objective']} · {total_label}")
        sections.setText("　".join(f"{name} {points if points is not None else '待自评'} / {cap}"
                                   for name, points, cap in breakdown(rows, record)))

    def save():
        updated = dict(record, updated_at=max(time.time(), record["updated_at"]+.001))
        for key, widgets in scores.items():
            updated[key] = [w.value() for w in widgets]
        updated["total"] = total(updated)
        try:
            write_json(web_records_path(window), merge_web_records(loaded_web_records(window), {"examSims":[updated]}))
        except OSError as error:
            QMessageBox.warning(dialog, "成绩未保存", str(error))
            return
        record.update(updated)
        refresh()

    body.addLayout(toolbar(button("保存五维自评并估分", save, "Primary"), None, video_button(dialog, window, lambda: record)))
    for task in read_json(ASSETS / "writing-tasks.json", []):
        if task["paper_key"] == record["paper_key"]:
            body.addWidget(label(task["prompt"]))
            body.addWidget(label(record.get("drafts", {}).get(task["uid"]) or "未作答", "Heading"))
            body.addWidget(label(task.get("reference") or "", "Muted"))
    body.addWidget(label("错题复盘", "Heading"))
    if rows is None and window.api.client:
        try:
            rows = grade_questions(window, window.api.request("papers/"+record["paper_key"]))
        except (RuntimeError, ValueError):
            rows = None
    refresh()
    if rows is None:
        body.addWidget(label("本机尚未缓存原卷。"))
    for q in rows or []:
        choice = record.get("answers", {}).get(q["uid"])
        if choice != q["answer"]:
            body.addWidget(label(f"{q['q_no']}. {q.get('stem') or ''}", "RowTitle"))
            body.addWidget(label("\n".join(f"{k}. {v}" for k,v in q["choices"])))
            body.addWidget(label(f"所选 {choice or '未答'} · 答案 {q['answer']}\n{q.get('analysis_text') or ''}"))
            from reading_widgets import cause_button
            body.addLayout(toolbar(video_button(dialog, window, lambda item=q: item),
                                   cause_button(dialog, window, q["uid"]), None))
    body.addStretch(1)
    layout.addWidget(button("完成复盘", dialog.accept))
    dialog.exec()
    dialog.deleteLater()
