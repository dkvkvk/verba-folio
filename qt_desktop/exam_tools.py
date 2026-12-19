"""Native score history, frequency deck builder and paginated review booklet."""
from datetime import datetime
from pathlib import Path

from PySide6.QtCore import QPointF, QRectF, QSizeF, Qt
from PySide6.QtGui import QColor, QFont, QPainter, QPen, QTextDocument, QPageSize
from PySide6.QtPrintSupport import QPrinter
from PySide6.QtWidgets import (QCheckBox, QDialog, QFileDialog, QListWidget, QMessageBox, QSpinBox,
                               QVBoxLayout, QWidget)

from cloud_sync import loaded_web_records, normalize_web_records
from exam_kit import EXAMS, booklet, concordance, enhanced_tsv, format_booklet, frequency, known_words
from exam_room import show_report
from runtime import exam_of, read_json, write_json
from sprint import wrong_rows
from sprint_widgets import load_question
from ui import ChoiceBox, block_text, button, fit_dialog, label, material_for, question_options, toolbar, wrap_list
from vocab_dicts import dictionary_words, local_book_id


def frequency_uid(data, sentence):
    """Find a real question for a synthetic frequency context, including cards from earlier backups."""
    text = " ".join((sentence or "").strip().strip("…").split())
    if not text:
        return None
    sections = {}
    for q in data["questions"]:
        material = material_for(data, q)
        if text in " ".join((q.get("stem") or "").split()) or any(
                text in " ".join((option or "").split()) for _, option in question_options(q, material)):
            return q["uid"]
        sections.setdefault(id(material), (q["uid"], material))
    for uid, material in sections.values():
        if text in " ".join(block_text(material.get("content")).split()):
            return uid
    return None


def picker(values, name):
    control = ChoiceBox()
    control.setAccessibleName(name)
    for key, text in values.items():
        control.addItem(text, key)
    return control


def checks(body, options):
    widgets = {k: QCheckBox(title) for k, title in options.items()}
    for check in widgets.values():
        check.setChecked(True)
    body.addLayout(toolbar(*widgets.values()))
    return widgets


def selected(widgets):
    return [k for k, w in widgets.items() if w.isChecked()]


def write_pdf(path, groups):
    printer = QPrinter(QPrinter.PrinterMode.HighResolution)
    printer.setOutputFormat(QPrinter.OutputFormat.PdfFormat)
    printer.setOutputFileName(str(path))
    printer.setPageSize(QPageSize(QPageSize.PageSizeId.A4))
    printer.setResolution(144)
    painter = QPainter()
    if not painter.begin(printer):
        raise OSError("无法创建 PDF，请检查保存位置。")
    try:
        left, width, top, bottom = 45, printer.width()-90, 95, printer.height()-85
        y, page = top, 1

        def header():
            painter.setPen(QColor("#254737"))
            painter.setFont(QFont("Microsoft YaHei", 12))
            painter.drawText(left, 54, "素笺研习    /    考前速记册")
            painter.drawLine(left, 70, width+left, 70)
            painter.drawText(left, bottom+42, f"Verba Folio     ·     {page}")

        header()
        for title, rows in groups.items():
            for index, row in enumerate(rows):
                doc = QTextDocument()
                doc.documentLayout().setPaintDevice(printer)
                doc.setDefaultFont(QFont("Microsoft YaHei", 10))
                doc.setDefaultStyleSheet("p { line-height: 145%; } h2 { color: #285a42; }")
                body = format_booklet({title: [row]}, html=True)
                doc.setHtml(body.split("</h1>" if not index else "</h2>", 1)[-1])
                doc.setPageSize(QSizeF(width, bottom-top))
                height = doc.size().height()
                for n in range(doc.pageCount()):
                    if n or (y > top and y+height > bottom):
                        if not printer.newPage():
                            raise OSError("PDF 分页失败。")
                        page += 1
                        header()
                        y = top
                    offset = n*(bottom-top)
                    painter.save()
                    painter.translate(left, y-offset)
                    doc.drawContents(painter, QRectF(0, offset, width, bottom-y))
                    painter.restore()
                    y += min(bottom-top, height-offset) + 14
    finally:
        painter.end()


class FrequencyDialog(QDialog):
    def __init__(self, vocab):
        super().__init__(vocab)
        self.vocab = vocab
        self.setWindowTitle("真题高频词")
        fit_dialog(self, 900, 680)
        body = QVBoxLayout(self)
        body.setContentsMargins(18, 16, 18, 16)
        body.setSpacing(12)
        self.exam = picker(EXAMS, "考试类别")
        self.years = picker({0:"全部年份",3:"近 3 年",5:"近 5 年"}, "年份窗口")
        self.minimum = QSpinBox()
        self.minimum.setRange(1,9999)
        self.minimum.setAccessibleName("最低考频")
        self.new = QCheckBox("仅看我未掌握的词")
        self.new.setChecked(True)
        body.addLayout(toolbar(self.exam,self.years,label("最低考频"),self.minimum,self.new))
        self.summary = label("", "Muted")
        body.addWidget(self.summary)
        self.list = QListWidget()
        wrap_list(self.list)
        self.list.setSpacing(7)
        body.addWidget(self.list)
        self.limit = picker({n:f"Top {n}" for n in (50,100,200)}, "词数")
        self.generate = button("生成专属高频词书", self.activate, "Primary")
        self.add = button("批量收入生词本", self.collect)
        body.addLayout(toolbar(self.limit, None, self.add, self.generate))
        for control in (self.exam,self.years):
            control.currentIndexChanged.connect(self.refresh)
        self.new.toggled.connect(self.refresh)
        self.minimum.valueChanged.connect(self.refresh)
        self.refresh()

    def refresh(self, *_):
        self.rows = frequency(concordance().get(self.exam.currentData(), []), self.vocab.book.items.values(),
                              self.years.currentData(), self.minimum.value(), self.new.isChecked(),
                              cleared=self.vocab.study.data.get("cleared"))
        self.list.clear()
        self.list.addItems([f"{r['term']}    {r['usphone']}    考过 {r['count']} 次    {r['meaning']}\n"
                            f"{r['example']}\n{r['paper_key']}    {' · '.join(r['dates'])}" for r in self.rows])
        self.add.setEnabled(bool(self.rows))
        self.generate.setEnabled(bool(self.rows))
        self.summary.setText(f"符合条件 {len(self.rows)} 词 · 按所选年份的出现次数排序")

    def activate(self):
        words = dictionary_words(self.rows[:self.limit.currentData()])
        book_id = local_book_id(words)
        info = dict(id=book_id, name=f"{self.exam.currentText()} · 真题高频 {len(words)}", length=len(words), category="本地词书")
        for row in words:
            row["book_id"] = book_id
        if self.vocab.attempt(lambda: write_json(self.vocab.cache.path(book_id), words)) and self.vocab.attempt(
                lambda: self.vocab.study.register_local(info)):
            self.vocab.activate_book(info, words)
            self.accept()

    def collect(self):
        rows = self.rows[:self.limit.currentData()]
        def save():
            self.vocab.book.merge([dict(r, contexts=[dict(paper_key=r["paper_key"], uid=r["paper_key"]+":freq:"+r["term"],
                                           title=r["year"]+" · 真题高频词", sentence=r["example"])]) for r in rows])
            mastered = known_words(self.vocab.book.items.values(), self.vocab.study.data.get("cleared"))
            for known, tag in ((False,"高频未掌握"), (True,"真题高频")):
                keys = [r["term"] for r in rows if (r["term"] in mastered) == known]
                if keys:
                    self.vocab.book.batch_tag(keys, [tag])
        if self.vocab.attempt(save):
            self.vocab.refresh_wordbook()
            self.refresh()
            self.summary.setText(f"已收入 {len(rows)} 词，保留原有学习进度。")


def anki_dialog(vocab, rows):
    dialog = QDialog(vocab)
    dialog.setWindowTitle("增强 Anki TSV")
    layout = QVBoxLayout(dialog)
    exam = picker(EXAMS, "考试类别")
    layout.addWidget(exam)
    extras = checks(layout, dict(example="真题原句",frequency="考频标签",note="个人笔记"))
    layout.addWidget(button("导出 TSV",dialog.accept,"Primary"))
    if dialog.exec():
        path, _ = QFileDialog.getSaveFileName(vocab,"导出 Anki","verba-anki.tsv","TSV (*.tsv)")
        if path:
            records = normalize_web_records(read_json(vocab.book.path.parent/"web-records.json", {}))
            def save():
                fields = selected(extras)
                api = getattr(vocab.window(), "api", None)
                notes = api.request("backup/export").get("notes", []) if "note" in fields and api and api.client else ()
                entries = concordance()[exam.currentData()] if {"frequency", "example"}.intersection(fields) else []
                Path(path).write_text(enhanced_tsv(rows, entries, records, fields, notes), encoding="utf-8")
            vocab.attempt(save)
    dialog.deleteLater()


class BookletDialog(QDialog):
    def __init__(self, window):
        super().__init__(window)
        self.app = window
        self.setWindowTitle("考前速记册导出")
        fit_dialog(self, 568, 404)
        body = QVBoxLayout(self)
        body.setContentsMargins(18, 16, 18, 16)
        body.setSpacing(12)
        self.exam = picker(EXAMS,"考试类别")
        self.exam.setCurrentIndex(max(0,self.exam.findData(getattr(window, "exam", "cet6"))))
        self.days = picker({0:"全部",7:"近 7 天",30:"近 30 天"},"汇编范围")
        self.mode = picker({0:"无答案刷题版",1:"带解析复盘版"},"输出模式")
        body.addLayout(toolbar(self.exam,self.days,self.mode))
        self.modules = checks(body,dict(wrong="待攻克错题",highlights="长难句与札记",words="生词与高频词",writing="写译高分稿（≥10）"))
        self.status = label("选择全部时间可补充尚未掌握的真题高频词。","Muted")
        body.addWidget(self.status)
        body.addLayout(toolbar(button("导出 Markdown",lambda: self.export(False)),None,
                               button("生成 PDF",lambda: self.export(True),"Primary")))

    def export(self, pdf):
        modules = selected(self.modules)
        exam = self.exam.currentData()
        records = loaded_web_records(self.app)
        questions = []
        if "wrong" in modules and self.app.api.client:
            native = self.app.api.request("review/wrong")["wrong"]
            for row in wrong_rows(native, records):
                if not row.get("resolved") and exam_of(row) == exam:
                    q = load_question(self.app, row["uid"])
                    if q:
                        questions.append(dict(q, last_review=row["last_review"]))
        groups = booklet(records,questions,list(self.app.book.items.values()),concordance()[exam],exam,
                         self.days.currentData(),modules,self.mode.currentData(),cleared=self.app.book.study.data.get("cleared"))
        if not groups:
            self.status.setText("没有符合条件的内容，请调整时间、考试或模块。")
            return
        ext = "pdf" if pdf else "md"
        path, _ = QFileDialog.getSaveFileName(self,"保存速记册",f"考前速记册-{self.exam.currentText()}.{ext}",f"*.{ext}")
        if path:
            try:
                if pdf:
                    write_pdf(path,groups)
                else:
                    Path(path).write_text(format_booklet(groups), encoding="utf-8")
                self.accept()
            except OSError as error:
                self.status.setText(str(error))


class Trend(QWidget):
    def __init__(self):
        super().__init__()
        self.rows = []
        self.cap = 710
        self.setMinimumHeight(155)
        self.setAccessibleName("模考客观分和总分曲线")

    def paintEvent(self, event):
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        w,h = self.width()-75,self.height()-36
        p.setPen(self.palette().text().color())
        p.drawText(4,20,str(self.cap))
        p.drawText(12,h+18,"0")
        p.drawLine(42,16,42,h+16)
        p.drawLine(42,h+16,w+50,h+16)
        for field, color in (("objective","#40917a"), ("total","#c18242")):
            previous = None
            p.setPen(QPen(QColor(color),2))
            for i,row in enumerate(self.rows):
                if field not in row:
                    previous = None
                    continue
                point = QPointF(46 + w*i/max(1,len(self.rows)-1), 16+h*(1-row[field]/self.cap))
                if previous is not None:
                    p.drawLine(previous,point)
                p.drawEllipse(point,3,3)
                previous = point
        p.end()


class ExamHistory(QWidget):
    def __init__(self, window):
        super().__init__()
        self.app = window
        self.records = []
        body = QVBoxLayout(self)
        self.exam = picker(EXAMS, "模考考试类别")
        self.exam.setCurrentIndex(max(0,self.exam.findData(getattr(window, "exam", "cet6"))))
        body.addLayout(toolbar(label("模考成绩曲线","Heading"),self.exam,None,
                               button("考前速记册导出",self.export)))
        self.chart = Trend()
        body.addWidget(self.chart)
        self.picker = ChoiceBox()
        self.picker.setAccessibleName("历次模考")
        self.open = button("成绩单与自评",self.review)
        body.addLayout(toolbar(label("青 · 客观分　赭 · 总分","Muted"),None,self.picker,self.open))
        self.exam.currentIndexChanged.connect(self.draw)

    def export(self):
        dialog = BookletDialog(self.app)
        dialog.exec()
        dialog.deleteLater()

    def refresh(self, records):
        self.records = records.get("examSims", [])
        self.draw()

    def draw(self, *_):
        exam = self.exam.currentData()
        self.chart.rows = sorted((r for r in self.records if r["exam"]==exam),key=lambda r:r["submitted_at"])
        self.chart.cap = 100 if exam == "kaoyan" else 710
        self.chart.update()
        self.picker.clear()
        self.open.setEnabled(bool(self.chart.rows))
        if not self.chart.rows:
            self.picker.addItem("暂无成绩")
        for r in reversed(self.chart.rows):
            day = datetime.fromtimestamp(r["submitted_at"]).strftime("%Y-%m-%d")
            self.picker.addItem(f"{day} · {r['paper_key']} · {r['objective']} / {r.get('total','待自评')}")

    def review(self):
        show_report(self.app, self.chart.rows[-1-self.picker.currentIndex()])
        self.refresh(loaded_web_records(self.app))
