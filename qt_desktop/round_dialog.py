"""A single native, keyboard-accessible study surface for today's three tasks."""
from datetime import date
from random import choice
import time

from PySide6.QtCore import Qt, QTimer
from PySide6.QtWidgets import QButtonGroup, QDialog, QPlainTextEdit, QScrollArea, QVBoxLayout

from practice import AnswerChoice
from smart_round import SAMPLES, open_passage, plan_round, rate_word, save_draft
from sprint import save_drill
from ui import box, button, choose, label, material_for, material_text, progress_bar, question_options, toolbar


class RoundDialog(QDialog):
    def __init__(self, window, minutes):
        super().__init__(window)
        self.app = window
        self.plan = plan_round(window, minutes)
        self.started = time.monotonic()
        self.reviewed = self.answered = self.correct = 0
        self.retries = {}
        self.draft = self.passage = None
        self.finished_round = False
        self.autosave = QTimer(self, interval=350, singleShot=True)
        self.autosave.timeout.connect(lambda: self.app.study_action(self.flush))
        self.setWindowTitle("今日智能一轮")
        self.resize(780, 584)
        body = QVBoxLayout(self)
        body.setContentsMargins(20, 18, 20, 16)
        body.setSpacing(12)
        self.exit = button("退出", self.reject, "Quiet")
        body.addLayout(toolbar(label(f"今日智能一轮 · {minutes} 分钟", "Heading"), None, self.exit))
        self.steps = [step for step, present in ((1, self.plan.cards), (2, self.plan.retries), (3, True)) if present]
        self.progress = progress_bar(len(self.steps))
        body.addWidget(self.progress)
        self.scroll = QScrollArea()
        self.scroll.setWidgetResizable(True)
        self.scroll.setFrameShape(QScrollArea.Shape.NoFrame)
        body.addWidget(self.scroll, 1)
        self.word()

    def page(self, step, title, *, numbered=False):
        current = self.steps.index(step) + 1
        self.progress.setValue(current)
        if numbered:
            title = f"{current} / {len(self.steps)}　{title}"
        previous = self.scroll.takeWidget()
        if previous:
            previous.hide()
            previous.deleteLater()
        card, rows = box("Card", 20, 14)
        self.scroll.setWidget(card)
        self.scroll.verticalScrollBar().setValue(0)
        rows.addWidget(label(title, "Heading"))
        return rows

    def action(self, title, handler, style="Primary"):
        return button(title, lambda: self.app.study_action(handler), style)

    def word(self, revealed=False):
        cards = self.plan.cards
        if not cards:
            self.retry()
            return
        card = cards[self.reviewed]
        kind = "熟词僻义" if "example" in card else "到期词卡"
        rows = self.page(1, f"{kind} · {self.reviewed + 1} / {len(cards)}", numbered=True)
        rows.addStretch()
        term = label(card["term"], "Title")
        term.setAlignment(Qt.AlignmentFlag.AlignCenter)
        rows.addWidget(term)
        if revealed:
            rows.addWidget(label(card["meaning"] or "暂无释义", "RowTitle"))
            if card.get("example"):
                rows.addWidget(label(card["example"], "Muted"))
            rows.addStretch()
            rows.addLayout(toolbar(None, self.action("还不熟", lambda: self.rate(False), "Secondary"),
                                   self.action("记得", lambda: self.rate(True)), None))
        else:
            rows.addStretch()
            rows.addLayout(toolbar(None, self.action("翻看释义", lambda: self.word(True)), None))

    def rate(self, known):
        rate_word(self.app.book, self.plan.cards[self.reviewed], known)
        self.reviewed += 1
        if self.reviewed < len(self.plan.cards):
            self.word()
            return
        rows = self.page(1, f"已温故 {self.reviewed} 词")
        rows.addWidget(label(f"接下来 · 错题小练 {len(self.plan.retries)} 题" if self.plan.retries
                             else "暂无可在本机重练的错题，接下来直接进入主练。", "Muted"))
        rows.addLayout(toolbar(self.action("继续下一项", self.retry), None))
        rows.addStretch()

    def options(self, rows, question, options, selected=""):
        rows.addWidget(label(f"{question['q_no']}. {question.get('stem') or '请选择答案'}", "RowTitle"))
        self.choice_group = QButtonGroup(self.scroll.widget())
        for key, text in options:
            item = AnswerChoice(key, text)
            self.choice_group.addButton(item.radio)
            item.radio.setProperty("answer", key)
            item.radio.setChecked(selected == key)
            rows.addWidget(item)
        return self.choice_group

    def retry(self):
        if not self.plan.retries:
            self.focus_task()
            return
        index = len(self.retries)
        if index == len(self.plan.retries):
            rows = self.page(2, f"错题小练已完成 · 答对 {self.correct} / {self.answered} 题")
            for q in self.plan.retries:
                answer = self.retries[q["uid"]]
                if answer != q["answer"]:
                    rows.addWidget(label(f"第 {q['q_no']} 题 · 选择 {answer} · 正解 {q['answer']}"))
                    if q.get("explanation"):
                        rows.addWidget(label(q["explanation"], "Muted"))
            rows.addLayout(toolbar(self.action("继续下一项", self.focus_task), None))
            rows.addStretch()
            return
        q = self.plan.retries[index]
        rows = self.page(2, f"错题小练 · {index + 1} / {len(self.plan.retries)}", numbered=True)
        rows.addWidget(label("高频错因 · " + self.plan.cause if self.plan.cause else "久未复习优先", "Muted"))
        if q.get("context"):
            context = label(q["context"])
            context.hide()
            toggle = button("查看原文", style="Quiet")
            toggle.setCheckable(True)
            toggle.toggled.connect(context.setVisible)
            toggle.toggled.connect(lambda shown: toggle.setText("收起原文" if shown else "查看原文"))
            rows.addLayout(toolbar(toggle, None))
            rows.addWidget(context)
        group = self.options(rows, q, q["choices"])
        submit = self.action("提交答案", lambda: self.grade_retry(q, group.checkedButton().property("answer")))
        submit.setEnabled(False)
        group.buttonClicked.connect(lambda _: submit.setEnabled(True))
        rows.addLayout(toolbar(submit, None))
        rows.addStretch()

    def grade_retry(self, question, answer):
        uid = question["uid"]
        save_drill(self.app, [question], {uid: answer})
        self.retries[uid] = answer
        self.answered += 1
        self.correct += int(question["answer"] == answer)
        self.retry()

    def focus_task(self):
        if self.plan.draft:
            rows = self.page(3, "继续上次写译", numbered=True)
            rows.addWidget(label(self.plan.draft["prompt"] or "本机暂无原题，可继续编辑已同步的草稿。"))
            self.draft = QPlainTextEdit()
            self.draft.setAccessibleName("我的习作")
            self.draft.setPlainText(self.plan.draft["record"]["draft"])
            self.draft.setMinimumHeight(168)
            rows.addWidget(self.draft, 1)
            end = self.action("完成练习", self.complete_draft)
            self.draft.textChanged.connect(lambda: end.setEnabled(bool(self.draft.toPlainText().strip())))
            self.draft.textChanged.connect(lambda: self.autosave.start())
            rows.addLayout(toolbar(label("自动保存草稿", "Muted"), None, end))
            self.draft.setFocus()
            return

        result = open_passage(self.app)
        if result:
            data, self.resumed = result
            questions = data["questions"]
            for q in questions:
                material = material_for(data, q)
                q["choices"] = question_options(q, material)
                q["context"] = material_text(material, q["section"])
            if questions and all(q["choices"] and q["context"] for q in questions):
                self.passage = data
                self.opened = time.monotonic()
                self.answers = dict(data["session"]["answers"])
                first = next((i for i, q in enumerate(questions) if not self.answers.get(q["uid"])), 0)
                self.read(first)
                return
        title, text = choice(SAMPLES)
        rows = self.page(3, "推荐阅读", numbered=True)
        rows.addWidget(label(title, "RowTitle"))
        rows.addWidget(label(text))
        rows.addLayout(toolbar(self.action("完成阅读", self.finish_round), None))
        rows.addStretch()

    def read(self, index):
        questions = self.passage["questions"]
        q = questions[index]
        header = "继续篇目" if self.resumed else "推荐阅读"
        rows = self.page(3, f"{header} · {index + 1} / {len(questions)}", numbered=True)
        context = label(q["context"])
        context.setTextInteractionFlags(Qt.TextInteractionFlag.TextSelectableByMouse)
        context.setVisible(index == 0)
        toggle = button("收起原文" if index == 0 else "查看原文", style="Quiet")
        toggle.setCheckable(True)
        toggle.setChecked(index == 0)
        toggle.toggled.connect(context.setVisible)
        toggle.toggled.connect(lambda shown: toggle.setText("收起原文" if shown else "查看原文"))
        rows.addLayout(toolbar(toggle, None))
        rows.addWidget(context)
        group = self.options(rows, q, q["choices"], self.answers.get(q["uid"]))
        back = self.action("上一题", lambda: self.read(index - 1), "Secondary")
        back.setEnabled(index > 0)
        forward = self.action("下一题", lambda: self.next_question(index))
        def update():
            forward.setEnabled(bool(self.answers.get(q["uid"])))
            if all(self.answers.get(row["uid"]) for row in questions):
                forward.setText("提交判分")
        def answer(control):
            self.answers[q["uid"]] = control.property("answer")
            self.app.study_action(lambda: self.save_answers(q))
            update()
        group.buttonClicked.connect(answer)
        update()
        rows.addLayout(toolbar(back, None, forward))
        rows.addStretch()

    def save_answers(self, current):
        session = self.passage["session"]
        elapsed = session["elapsed_sec"] + int(time.monotonic() - self.opened)
        self.app.api.request(f"sessions/{session['id']}", "PUT", data={
            "answers": self.answers, "current_uid": current["uid"], "elapsed_sec": elapsed, "timer_paused": True})

    def next_question(self, index):
        questions = self.passage["questions"]
        for i in [*range(index + 1, len(questions)), *range(index)]:
            if not self.answers.get(questions[i]["uid"]):
                self.read(i)
                return
        self.save_answers(questions[index])
        sid = self.passage["session"]["id"]
        result = self.app.api.request(f"sessions/{sid}/submit", "POST")["result"]
        self.correct += result["correct"]
        self.answered += result["correct"] + result["wrong"]
        self.finish_round()

    def flush(self, completed=False):
        self.autosave.stop()
        if self.draft is not None:
            save_draft(self.app, self.plan.draft, self.draft.toPlainText(), completed)

    def complete_draft(self):
        self.flush(completed=True)
        self.draft = None
        self.finish_round()

    def finish_round(self):
        self.finished_round = True
        self.exit.hide()
        elapsed = int(time.monotonic() - self.started)
        percent = int(self.correct * 100 / self.answered + .5) if self.answered else None
        accuracy = f"{percent}%（{self.correct}/{self.answered}）" if percent is not None else "—"
        summary = ("用时 %02d:%02d" % divmod(elapsed, 60)) + f" · 温故 {self.reviewed} 词 · 客观题正确率 {accuracy}"
        self.app.prefs["today_round"] = {"day": date.today().isoformat(), "summary": summary}
        rows = self.page(3, "本轮小结")
        rows.addWidget(label("本轮已完成", "RowTitle"))
        rows.addWidget(label(summary))
        rows.addLayout(toolbar(self.action("返回今日日课", self.accept), None))
        rows.addStretch()
        self.app.save_prefs()

    def reject(self):
        if self.finished_round or choose(self, "已完成的练习和草稿会保留，本轮不会记为完成。确认退出？", "结束本轮"):
            super().reject()

    def done(self, result):
        try:
            self.flush()
        except (ValueError, OSError) as exc:
            if not choose(self, f"{exc}\n放弃未保存的文字并退出？", "草稿尚未保存"):
                return
        super().done(result)
