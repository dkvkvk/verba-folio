from pathlib import Path
import re
import threading

from PySide6.QtCore import QEvent, QObject, QPoint, QRectF, QRunnable, QSize, Signal, Qt
from PySide6.QtGui import (QBrush, QColor, QFont, QIcon, QPainter, QPainterPath, QPen, QPixmap,
                           QTextBlockFormat, QTextCharFormat, QTextCursor)
from PySide6.QtWidgets import (QAbstractItemView, QApplication, QButtonGroup, QComboBox, QFrame, QHBoxLayout,
                               QLabel, QListView, QMenu, QMessageBox, QProgressBar, QProxyStyle, QPushButton,
                               QScrollArea, QStyle, QStyleOptionButton, QStyledItemDelegate, QTableWidget,
                               QTableWidgetItem, QTextEdit, QVBoxLayout, QWidget)

from runtime import Cancelled

_CJK_CHAR_RE = re.compile(r"[\u3400-\u9fff\u3000-\u303f\uff00-\uffef]")
_CJK_INNER_SPACE_RE = re.compile(r"([\u3400-\u9fff])[ \t]+(?=[\u3400-\u9fff])")
_READING_HEADING_LINES = {
    "中英对照", "参考译文", "文章段落译文", "参考范文", "范文译文", "句子精讲", "听力原文", "词库",
}


class AppStyle(QProxyStyle):
    """Consistent Fusion-based style with crisp vector checkboxes and no dotted focus rects."""

    def __init__(self):
        super().__init__("Fusion")

    def pixelMetric(self, metric, option=None, widget=None):
        if metric in (QStyle.PixelMetric.PM_IndicatorWidth, QStyle.PixelMetric.PM_IndicatorHeight):
            return 16
        return super().pixelMetric(metric, option, widget)

    def drawPrimitive(self, element, option, painter, widget=None):
        if element == QStyle.PrimitiveElement.PE_FrameFocusRect:
            return
        if element == QStyle.PrimitiveElement.PE_IndicatorCheckBox:
            colors = theme_colors(bool(QApplication.instance().property("cetDarkTheme")))
            rect = QRectF(option.rect).adjusted(0.75, 0.75, -0.75, -0.75)
            side = min(rect.width(), rect.height())
            box_rect = QRectF(
                rect.center().x() - side / 2,
                rect.center().y() - side / 2,
                side,
                side,
            )
            enabled = bool(option.state & QStyle.StateFlag.State_Enabled)
            hovered = bool(option.state & QStyle.StateFlag.State_MouseOver)
            checked = bool(option.state & QStyle.StateFlag.State_On)
            partial = bool(option.state & QStyle.StateFlag.State_NoChange)

            painter.save()
            painter.setRenderHint(QPainter.RenderHint.Antialiasing)

            if checked or partial:
                fill = QColor(colors["accent"] if enabled else colors["disabled"])
                border = fill
            else:
                fill = QColor(colors["hover_card"] if (hovered and enabled) else (colors["sheet"] if enabled else colors["faint"]))
                border = QColor(colors["accent"] if (hovered and enabled) else (colors["border_strong"] if enabled else colors["border"]))

            painter.setPen(QPen(border, 1.25))
            painter.setBrush(fill)
            painter.drawRoundedRect(box_rect, 5.5, 5.5)

            if checked:
                check = QPainterPath()
                cx, cy, s = box_rect.center().x(), box_rect.center().y(), box_rect.width()
                check.moveTo(cx - s * 0.27, cy + s * 0.02)
                check.lineTo(cx - s * 0.06, cy + s * 0.23)
                check.lineTo(cx + s * 0.29, cy - s * 0.20)
                painter.setPen(QPen(QColor(colors["on"]), 1.85, Qt.PenStyle.SolidLine,
                                    Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin))
                painter.setBrush(Qt.BrushStyle.NoBrush)
                painter.drawPath(check)
            elif partial:
                painter.setPen(QPen(QColor(colors["on"]), 1.85, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
                painter.drawLine(
                    QPoint(int(box_rect.left() + 4), int(box_rect.center().y())),
                    QPoint(int(box_rect.right() - 4), int(box_rect.center().y())),
                )
            painter.restore()
            return
        super().drawPrimitive(element, option, painter, widget)


def button(text, handler=None, style="Secondary"):
    control = QPushButton(text)
    control.setAutoDefault(False)
    control.setObjectName(style)
    control.setCursor(Qt.CursorShape.PointingHandCursor)
    if handler:
        control.clicked.connect(lambda _=False: handler())
    return control


def rounded_menu(parent=None):
    menu = QMenu(parent)
    menu.setWindowFlags(
        Qt.WindowType.Popup | Qt.WindowType.FramelessWindowHint | Qt.WindowType.NoDropShadowWindowHint
    )
    menu.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground, True)
    return menu


def menu_button(text, entries, style="Secondary"):
    control = button(text, style=style)
    menu = rounded_menu(control)
    for caption, handler in entries:
        action = menu.addAction(caption)
        action.setEnabled(handler is not None)
        if handler is not None:
            action.triggered.connect(lambda _=False, callback=handler: callback())
    control.setMenu(menu)
    return control


def label(text, style=""):
    obj = QLabel(text)
    obj.setWordWrap(True)
    obj.setTextFormat(Qt.TextFormat.PlainText)
    obj.setObjectName(style)
    return obj


def box(name="Card", margin=20, spacing=12):
    view = QFrame()
    view.setObjectName(name)
    layout = QVBoxLayout(view)
    layout.setContentsMargins(margin, margin, margin, margin)
    layout.setSpacing(spacing)
    return view, layout


def toolbar(*items):
    layout = QHBoxLayout()
    layout.setSpacing(8)
    for item in items:
        if item is None:
            layout.addStretch(1)
        else:
            layout.addWidget(item)
    return layout


def divider():
    line = QFrame()
    line.setObjectName("Divider")
    line.setFrameShape(QFrame.Shape.NoFrame)
    line.setFixedHeight(1)
    return line


def progress_bar(maximum=100, value=0, weak=False):
    bar = QProgressBar()
    bar.setObjectName("WeakBar" if weak else "ThinBar")
    bar.setRange(0, max(1, maximum))
    bar.setValue(min(value, bar.maximum()))
    bar.setTextVisible(False)
    bar.setFixedHeight(7)
    return bar


def metric_strip(captions):
    row = QHBoxLayout()
    row.setSpacing(12)
    values = []
    for caption in captions:
        card, body = box("Card", 18, 6)
        body.addWidget(label(caption, "Muted"))
        value = label("—", "Metric")
        body.addWidget(value)
        values.append(value)
        row.addWidget(card, 1)
    return row, values


def table(headers):
    widget = QTableWidget(0, len(headers))
    widget.setHorizontalHeaderLabels(headers)
    widget.verticalHeader().hide()
    widget.verticalHeader().setDefaultSectionSize(46)
    widget.horizontalHeader().setDefaultAlignment(Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignVCenter)
    widget.horizontalHeader().setStretchLastSection(True)
    widget.setSelectionBehavior(QAbstractItemView.SelectionBehavior.SelectRows)
    widget.setSelectionMode(QAbstractItemView.SelectionMode.SingleSelection)
    widget.setEditTriggers(QAbstractItemView.EditTrigger.NoEditTriggers)
    widget.setShowGrid(False)
    widget.setAlternatingRowColors(False)
    return widget


def set_rows(widget, rows):
    widget.setUpdatesEnabled(False)
    try:
        widget.setRowCount(len(rows))
        for index, values in enumerate(rows):
            for col, value in enumerate(values):
                item = QTableWidgetItem(str(value if value is not None else "—"))
                widget.setItem(index, col, item)
    finally:
        widget.setUpdatesEnabled(True)


def highlight_column(widget, column):
    color = QColor(theme_colors(QApplication.instance().property("cetDarkTheme"))["accent"])
    for index in range(widget.rowCount()):
        item = widget.item(index, column)
        if item is not None:
            item.setForeground(QBrush(color))


def reader():
    view = QTextEdit()
    view.setReadOnly(True)
    view.setAcceptRichText(False)
    view.document().setDocumentMargin(18)
    return view


def fit_dialog(dialog, width, height):
    """All sizes here are logical pixels, including the screen's work area."""
    parent = dialog.parentWidget().window()
    screen = parent.screen().availableGeometry()
    available = parent.size()
    if QApplication.platformName() != "offscreen":
        available = available.boundedTo(screen.size())
    dialog.resize(min(width, max(320, available.width() - 32)), min(height, max(300, available.height() - 56)))


def wrap_list(view):
    view.setWordWrap(True)
    view.setTextElideMode(Qt.TextElideMode.ElideNone)
    view.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
    view.setResizeMode(QListView.ResizeMode.Adjust)
    view.setVerticalScrollMode(QAbstractItemView.ScrollMode.ScrollPerPixel)


def scroll_body():
    scroll = QScrollArea()
    scroll.setWidgetResizable(True)
    scroll.setFrameShape(QFrame.Shape.NoFrame)
    content = QWidget()
    layout = QVBoxLayout(content)
    layout.setContentsMargins(32, 26, 32, 28)
    layout.setSpacing(18)
    scroll.setWidget(content)
    return scroll, layout


def choose(parent, text, title="素笺研习"):
    return QMessageBox.question(parent, title, text, QMessageBox.StandardButton.Yes | QMessageBox.StandardButton.No,
                                QMessageBox.StandardButton.No) == QMessageBox.StandardButton.Yes


class _ChoiceItemDelegate(QStyledItemDelegate):
    """Custom-painted popup menu rows: rounded pill highlight, zero harsh native blue."""

    def __init__(self, combo):
        super().__init__(combo)
        self.combo = combo

    def sizeHint(self, option, index):
        base = super().sizeHint(option, index)
        return QSize(base.width() + 28, 36)

    def paint(self, painter, option, index):
        colors = theme_colors(bool(QApplication.instance().property("cetDarkTheme")))
        enabled = bool(option.state & QStyle.StateFlag.State_Enabled)
        hovered = bool(option.state & QStyle.StateFlag.State_MouseOver)
        selected = bool(option.state & QStyle.StateFlag.State_Selected) or (index.row() == self.combo.currentIndex())

        painter.save()
        painter.setRenderHint(QPainter.RenderHint.Antialiasing)
        pill = QRectF(option.rect).adjusted(2, 1.5, -2, -1.5)

        if selected and enabled:
            painter.setPen(Qt.PenStyle.NoPen)
            painter.setBrush(QColor(colors["selected"]))
            painter.drawRoundedRect(pill, 9, 9)
        elif hovered and enabled:
            painter.setPen(Qt.PenStyle.NoPen)
            painter.setBrush(QColor(colors["hover"]))
            painter.drawRoundedRect(pill, 9, 9)

        font = QFont(option.font)
        font.setWeight(QFont.Weight.Bold if selected else QFont.Weight.Normal)
        painter.setFont(font)
        text_color = colors["accent"] if (selected and enabled) else (colors["ink"] if enabled else colors["disabled"])
        painter.setPen(QColor(text_color))

        text_rect = pill.adjusted(10, 0, -26 if selected else -10, 0)
        text = painter.fontMetrics().elidedText(str(index.data() or ""), Qt.TextElideMode.ElideRight, int(text_rect.width()))
        painter.drawText(text_rect, Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignVCenter, text)

        if selected and enabled:
            cx, cy = pill.right() - 14, pill.center().y()
            check = QPainterPath()
            check.moveTo(cx - 4.2, cy + 0.3)
            check.lineTo(cx - 1.2, cy + 3.3)
            check.lineTo(cx + 4.3, cy - 3.0)
            painter.setPen(QPen(QColor(colors["accent"]), 1.75, Qt.PenStyle.SolidLine,
                                Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin))
            painter.setBrush(Qt.BrushStyle.NoBrush)
            painter.drawPath(check)
        painter.restore()


class ChoiceBox(QComboBox):
    """Custom-painted dropdown selector with a polished rounded popup menu."""

    def __init__(self, parent=None):
        super().__init__(parent)
        self._popup_open = False
        self.setMinimumHeight(36)
        self.setCursor(Qt.CursorShape.PointingHandCursor)
        view = QListView(self)
        view.setObjectName("ChoicePopupList")
        view.setMouseTracking(True)
        view.setFrameShape(QFrame.Shape.NoFrame)
        view.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        view.setVerticalScrollMode(QAbstractItemView.ScrollMode.ScrollPerPixel)
        view.setSpacing(2)
        view.viewport().setAutoFillBackground(False)
        self.setView(view)
        self.setItemDelegate(_ChoiceItemDelegate(self))

    def sizeHint(self):
        hint = super().sizeHint()
        return QSize(hint.width() + 18, max(36, hint.height()))

    def minimumSizeHint(self):
        hint = super().minimumSizeHint()
        return QSize(hint.width() + 18, max(36, hint.height()))

    def showPopup(self):
        self._popup_open = True
        view = self.view()
        metrics = self.fontMetrics()
        max_w = self.width()
        for idx in range(self.count()):
            max_w = max(max_w, metrics.horizontalAdvance(self.itemText(idx)) + 52)
        view.setMinimumWidth(max_w)
        container = view.parentWidget()
        if container is not None and container is not self:
            container.setObjectName("ChoicePopupContainer")
            if isinstance(container, QFrame):
                container.setFrameShape(QFrame.Shape.NoFrame)
                container.setLineWidth(0)
            container.setWindowFlags(
                Qt.WindowType.Popup | Qt.WindowType.FramelessWindowHint | Qt.WindowType.NoDropShadowWindowHint
            )
            container.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground, True)
            container.setAutoFillBackground(False)
            container.setStyleSheet("QFrame#ChoicePopupContainer { background: transparent; border: 0; }")
        self.update()
        super().showPopup()
        if container is not None and container is not self:
            pos = self.mapToGlobal(QPoint(0, self.height() + 4))
            screen = self.screen()
            if screen is not None:
                avail = screen.availableGeometry()
                if pos.y() + container.height() > avail.bottom():
                    pos.setY(max(avail.top(), self.mapToGlobal(QPoint(0, 0)).y() - container.height() - 4))
                if pos.x() + container.width() > avail.right():
                    pos.setX(max(avail.left(), avail.right() - container.width()))
            container.move(pos)

    def hidePopup(self):
        super().hidePopup()
        self._popup_open = False
        self.update()

    def paintEvent(self, _event):
        colors = theme_colors(bool(QApplication.instance().property("cetDarkTheme")))
        painter = QPainter(self)
        painter.setRenderHint(QPainter.RenderHint.Antialiasing)

        active = self._popup_open or (self.hasFocus() and self.isEnabled())
        border = "accent" if active else "border_strong"
        fill = "faint" if not self.isEnabled() else "hover_card" if self.underMouse() else "sheet"
        rect = QRectF(self.rect()).adjusted(0.5, 0.5, -0.5, -0.5)
        painter.setPen(QPen(QColor(colors[border]), 1.2 if active else 1.0))
        painter.setBrush(QColor(colors[fill]))
        painter.drawRoundedRect(rect, 11, 11)

        painter.setFont(self.font())
        painter.setPen(QColor(colors["ink" if self.isEnabled() else "mute"]))
        text_rect = self.rect().adjusted(12, 0, -28, 0)
        text = self.fontMetrics().elidedText(self.currentText(), Qt.TextElideMode.ElideRight, text_rect.width())
        painter.drawText(text_rect, Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignVCenter, text)

        x, y = self.width() - 15, self.height() / 2.0
        chevron = QPainterPath()
        if self._popup_open:
            chevron.moveTo(x - 4, y + 1.8)
            chevron.lineTo(x, y - 2.2)
            chevron.lineTo(x + 4, y + 1.8)
        else:
            chevron.moveTo(x - 4, y - 1.8)
            chevron.lineTo(x, y + 2.2)
            chevron.lineTo(x + 4, y - 1.8)
        painter.setPen(QPen(QColor(colors["accent" if active else "mute"]), 1.5, Qt.PenStyle.SolidLine,
                            Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin))
        painter.setBrush(Qt.BrushStyle.NoBrush)
        painter.drawPath(chevron)


class SegmentedOptions(QFrame):
    currentIndexChanged = Signal(int)

    def __init__(self, options):
        super().__init__()
        self.setObjectName("SegmentTrack")
        self.values = tuple(value for _, value in options)
        self.group = QButtonGroup(self)
        self.index = 0
        layout = QHBoxLayout(self)
        layout.setContentsMargins(3, 3, 3, 3)
        layout.setSpacing(2)
        for index, (caption, _) in enumerate(options):
            control = button(caption, style="Segment")
            control.setCheckable(True)
            self.group.addButton(control, index)
            layout.addWidget(control)
        self.group.button(0).setChecked(True)
        self.group.idClicked.connect(self.setCurrentIndex)

    def currentData(self):
        return self.values[self.index]

    def setCurrentIndex(self, index):
        if 0 <= index < len(self.values) and index != self.index:
            self.index = index
            self.group.button(index).setChecked(True)
            self.currentIndexChanged.emit(index)


def navigation_icon(name, active, dark):
    colors = theme_colors(dark)
    size = 18
    scale = 2
    pixmap = QPixmap(size * scale, size * scale)
    pixmap.setDevicePixelRatio(scale)
    pixmap.fill(Qt.GlobalColor.transparent)
    painter = QPainter(pixmap)
    painter.setRenderHint(QPainter.RenderHint.Antialiasing)
    painter.setPen(QPen(QColor(colors["accent" if active else "mute"]), 1.5, Qt.PenStyle.SolidLine,
                        Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin))
    if name == "today":
        # Calendar with a subtle checkmark
        painter.drawRoundedRect(QRectF(2.5, 3.5, 13, 12), 2.2, 2.2)
        painter.drawLine(QRectF(6, 2, 6, 4.5).topLeft(), QRectF(6, 2, 6, 4.5).bottomLeft())
        painter.drawLine(QRectF(12, 2, 12, 4.5).topLeft(), QRectF(12, 2, 12, 4.5).bottomLeft())
        painter.drawLine(QRectF(3, 7, 15, 7).topLeft(), QRectF(3, 7, 15, 7).topRight())
        path = QPainterPath()
        path.moveTo(6.3, 11.2)
        path.lineTo(8.3, 13.0)
        path.lineTo(11.9, 9.5)
        painter.drawPath(path)
    elif name == "words":
        # Open book
        painter.drawRoundedRect(QRectF(2, 3.2, 14, 11.6), 2.0, 2.0)
        painter.drawLine(9, 4, 9, 14)
        painter.drawLine(QRectF(4.5, 6.8, 2.8, 0).topLeft(), QRectF(7.3, 6.8, 0, 0).topLeft())
        painter.drawLine(QRectF(10.7, 6.8, 2.8, 0).topLeft(), QRectF(13.5, 6.8, 0, 0).topLeft())
    elif name == "listening":
        # Headphones
        painter.drawArc(QRectF(2.8, 2.6, 12.4, 12.4), 0, 180 * 16)
        painter.drawRoundedRect(QRectF(2.2, 8.5, 3.5, 5.8), 1.4, 1.4)
        painter.drawRoundedRect(QRectF(12.3, 8.5, 3.5, 5.8), 1.4, 1.4)
    elif name == "papers":
        # Stacked exam paper sheets
        painter.drawRoundedRect(QRectF(4.5, 2.2, 10.5, 13), 1.8, 1.8)
        back = QPainterPath()
        back.moveTo(4.5, 5.0)
        back.lineTo(2.8, 5.0)
        back.lineTo(2.8, 15.8)
        back.lineTo(12.2, 15.8)
        painter.drawPath(back)
        painter.drawLine(7, 6.2, 12.5, 6.2)
        painter.drawLine(7, 9.2, 12.5, 9.2)
        painter.drawLine(7, 12.2, 10.5, 12.2)
    elif name == "review":
        # Bookmark ribbon
        bookmark = QPainterPath()
        bookmark.moveTo(4.5, 2.6)
        bookmark.lineTo(13.5, 2.6)
        bookmark.lineTo(13.5, 15.4)
        bookmark.lineTo(9.0, 12.2)
        bookmark.lineTo(4.5, 15.4)
        bookmark.closeSubpath()
        painter.drawPath(bookmark)
    elif name == "study":
        # Bar chart
        painter.drawLine(QRectF(2.5, 15.2, 13, 0).topLeft(), QRectF(15.5, 15.2, 0, 0).topLeft())
        for x, top in ((4.8, 10.2), (9.0, 6.5), (13.2, 3.5)):
            painter.drawLine(QRectF(x, 14.5, 0, 0).topLeft(), QRectF(x, top, 0, 0).topLeft())
    elif name == "report":
        # Clipboard with check lines
        painter.drawRoundedRect(QRectF(3.2, 3.2, 11.6, 12.6), 1.8, 1.8)
        painter.drawRoundedRect(QRectF(6.5, 1.8, 5, 2.6), 1.0, 1.0)
        painter.drawLine(6.2, 8.2, 11.8, 8.2)
        painter.drawLine(6.2, 11.4, 10.2, 11.4)
    elif name == "assistant":
        # Curved 4-point sparkle
        spark = QPainterPath()
        spark.moveTo(9, 2.0)
        spark.quadTo(9.5, 8.5, 16.0, 9.0)
        spark.quadTo(9.5, 9.5, 9.0, 16.0)
        spark.quadTo(8.5, 9.5, 2.0, 9.0)
        spark.quadTo(8.5, 8.5, 9.0, 2.0)
        painter.drawPath(spark)
    elif name == "settings":
        # Clean slider controls
        for y, knob_x in ((5.2, 6.5), (9.0, 11.5), (12.8, 7.8)):
            painter.drawLine(QRectF(2.6, y, 0, 0).topLeft(), QRectF(15.4, y, 0, 0).topLeft())
            painter.setBrush(QColor(colors["nav"]))
            painter.drawEllipse(QRectF(knob_x - 1.8, y - 1.8, 3.6, 3.6))
        painter.setBrush(Qt.BrushStyle.NoBrush)
    elif name == "plugins" or str(name).startswith("plugin:"):
        # Isometric plugin cube
        cube = QPainterPath()
        cube.moveTo(9.0, 2.2)
        cube.lineTo(15.0, 5.5)
        cube.lineTo(15.0, 12.5)
        cube.lineTo(9.0, 15.8)
        cube.lineTo(3.0, 12.5)
        cube.lineTo(3.0, 5.5)
        cube.closeSubpath()
        painter.drawPath(cube)
        painter.drawLine(QRectF(3.0, 5.5, 0, 0).topLeft(), QRectF(9.0, 9.0, 0, 0).topLeft())
        painter.drawLine(QRectF(15.0, 5.5, 0, 0).topLeft(), QRectF(9.0, 9.0, 0, 0).topLeft())
        painter.drawLine(QRectF(9.0, 9.0, 0, 0).topLeft(), QRectF(9.0, 15.8, 0, 0).topLeft())
    else:
        painter.drawRoundedRect(QRectF(3, 2, 12, 14), 1.8, 1.8)
        painter.drawLine(6, 7, 12, 7)
        painter.drawLine(6, 11, 12, 11)
    painter.end()
    return QIcon(pixmap)


class Signals(QObject):
    succeeded = Signal(object)
    failed = Signal(str)
    progress = Signal(int)


class Job(QRunnable):
    def __init__(self, action):
        super().__init__()
        self.action = action
        self.signals = Signals()
        self.stop = threading.Event()

    def run(self):
        try:
            result = self.action(self.signals.progress.emit, self.stop)
        except Cancelled:
            self.signals.failed.emit("下载已取消。")
        except Exception as error:
            self.signals.failed.emit(str(error))
        else:
            self.signals.succeeded.emit(result)


THEME_PRESETS = {
    "oxford": {
        "label": "瓷白靛蓝 · 现代书院（默认）",
        "fonts": {
            "ui": "plex_noto",
            "display": "newsreader_serif",
            "reading": "newsreader_kai",
            "mono": "plex_mono",
        },
        "light": dict(
            bg="#F6F8FC",
            nav="#F0F4FA",
            sheet="#FFFFFF",
            faint="#EEF2F9",
            border="#DDE4F0",
            border_strong="#C6D2E4",
            ink="#0F172A",
            ink_soft="#273449",
            mute="#4B5B73",
            disabled="#94A3B8",
            accent="#2451C6",
            accent_hover="#1D43AA",
            press="#163487",
            on="#FFFFFF",
            selected="#E6EEFF",
            selected_border="#B8CEF8",
            hover="#E8EEF8",
            hover_card="#F8FAFE",
            focus="#3B68DF",
            weak="#B45309",
            success="#16794F",
            success_bg="#E6F6EE",
            danger="#C81E45",
            danger_bg="#FDECEF",
            mark_bg="#FBE8A6",
            mark_ink="#1E2430",
            code_bg="#E8EEF7",
        ),
        "dark": dict(
            bg="#0B1120",
            nav="#080D19",
            sheet="#121B2E",
            faint="#1A253D",
            border="#233250",
            border_strong="#334870",
            ink="#F1F5F9",
            ink_soft="#CBD5E1",
            mute="#A8B8D0",
            disabled="#64748B",
            accent="#8FB4FF",
            accent_hover="#A6C4FF",
            press="#6F9AF7",
            on="#0B1120",
            selected="#1B2B4E",
            selected_border="#365187",
            hover="#1E2C47",
            hover_card="#162238",
            focus="#8FB4FF",
            weak="#F0A846",
            success="#4CD09B",
            success_bg="#143528",
            danger="#F57A93",
            danger_bg="#3C1925",
            mark_bg="#5E4D1F",
            mark_ink="#FAF3D7",
            code_bg="#1C2942",
        ),
    },
    "modern": {
        "label": "晴空碧青 · 冷静专研",
        "fonts": {
            "ui": "inter_noto",
            "display": "inter_noto",
            "reading": "literata_noto",
            "mono": "jetbrains_mono",
        },
        "light": dict(
            bg="#F5FAFA",
            nav="#EDF6F6",
            sheet="#FFFFFF",
            faint="#EAF4F4",
            border="#D5E6E8",
            border_strong="#B8D2D6",
            ink="#0F2024",
            ink_soft="#253D42",
            mute="#415B61",
            disabled="#8FA8AD",
            accent="#0B666E",
            accent_hover="#08535A",
            press="#064147",
            on="#FFFFFF",
            selected="#DEF2F4",
            selected_border="#A6D7DC",
            hover="#E3F1F2",
            hover_card="#F7FCFC",
            focus="#16838D",
            weak="#B45309",
            success="#157A57",
            success_bg="#E5F6EE",
            danger="#C81E45",
            danger_bg="#FDECEF",
            mark_bg="#F6E5A7",
            mark_ink="#122124",
            code_bg="#E3F0F1",
        ),
        "dark": dict(
            bg="#0A1417",
            nav="#070F12",
            sheet="#101F24",
            faint="#172C33",
            border="#203B43",
            border_strong="#2F535E",
            ink="#EDF7F7",
            ink_soft="#C8E0E2",
            mute="#A4C2C7",
            disabled="#5B787F",
            accent="#68D7DF",
            accent_hover="#83E1E8",
            press="#4AC3CC",
            on="#071316",
            selected="#15333B",
            selected_border="#2A5D6A",
            hover="#1A353D",
            hover_card="#14272D",
            focus="#68D7DF",
            weak="#F0A846",
            success="#4CD09B",
            success_bg="#143528",
            danger="#F57A93",
            danger_bg="#3C1925",
            mark_bg="#5E4D1F",
            mark_ink="#FAF3D7",
            code_bg="#182F36",
        ),
    },
    "notebook": {
        "label": "温润暖纸 · 松烟黛绿",
        "fonts": {
            "ui": "inter_noto",
            "display": "lora_kai",
            "reading": "sourceserif_kai",
            "mono": "jetbrains_mono",
        },
        "light": dict(
            bg="#F8F6F1",
            nav="#F2EFE7",
            sheet="#FFFEFB",
            faint="#EFECE4",
            border="#DED9CD",
            border_strong="#C7BFAF",
            ink="#1C241F",
            ink_soft="#344039",
            mute="#4D5B53",
            disabled="#9AA39C",
            accent="#1B5E46",
            accent_hover="#144B37",
            press="#0F3A2A",
            on="#FFFFFF",
            selected="#E0F0E9",
            selected_border="#AED3C2",
            hover="#E9E5DB",
            hover_card="#FBF9F4",
            focus="#2A7A5D",
            weak="#B45309",
            success="#1B6E4B",
            success_bg="#E6F4EC",
            danger="#BE2A3E",
            danger_bg="#FCECEF",
            mark_bg="#F5E1A4",
            mark_ink="#1C241F",
            code_bg="#EBE7DD",
        ),
        "dark": dict(
            bg="#0F1613",
            nav="#0B110E",
            sheet="#16201C",
            faint="#1F2D27",
            border="#283A32",
            border_strong="#3B5449",
            ink="#EEF2EE",
            ink_soft="#CCD8D0",
            mute="#A8BCB0",
            disabled="#64756B",
            accent="#7AD8B0",
            accent_hover="#93E2C0",
            press="#5EC499",
            on="#0B1510",
            selected="#1A352A",
            selected_border="#2F5E4B",
            hover="#21352C",
            hover_card="#1A2822",
            focus="#7AD8B0",
            weak="#F0A846",
            success="#5FD39E",
            success_bg="#163527",
            danger="#F27D8B",
            danger_bg="#3B1D24",
            mark_bg="#5E4D1F",
            mark_ink="#FAF3D7",
            code_bg="#213029",
        ),
    },
}

FONT_OPTIONS = {
    "ui": {
        "plex_noto": ("IBM Plex Sans + 微软雅黑（推荐）", '"IBM Plex Sans","Microsoft YaHei UI","CET Study Sans",sans-serif', ["IBM Plex Sans", "Microsoft YaHei UI", "CET Study Sans"]),
        "inter_noto": ("Inter + 微软雅黑", '"Inter","Microsoft YaHei UI","CET Study Sans",sans-serif', ["Inter", "Microsoft YaHei UI", "CET Study Sans"]),
        "plex_source": ("IBM Plex Sans + 思源黑体（增强）", '"IBM Plex Sans","CET Study Sans","Microsoft YaHei UI",sans-serif', ["IBM Plex Sans", "CET Study Sans", "Microsoft YaHei UI"]),
        "kai_ui": ("Inter + 霞鹜文楷", '"Inter","CET Study Kai","Microsoft YaHei UI","CET Study Sans",sans-serif', ["Inter", "CET Study Kai", "Microsoft YaHei UI", "CET Study Sans"]),
        "system_ui": ("系统默认（微软雅黑）", '"Segoe UI","Microsoft YaHei UI",sans-serif', ["Segoe UI", "Microsoft YaHei UI"]),
    },
    "display": {
        "newsreader_serif": ("Newsreader + 思源宋体", '"Newsreader","CET Study Serif","CET Study Sans","Microsoft YaHei UI",serif', ["Newsreader", "CET Study Serif", "CET Study Sans", "Microsoft YaHei UI"]),
        "inter_noto": ("Inter + 思源黑体（现代无衬线）", '"Inter","CET Study Sans","Microsoft YaHei UI",sans-serif', ["Inter", "CET Study Sans", "Microsoft YaHei UI"]),
        "lora_kai": ("Lora + 霞鹜文楷（轻雅手账）", '"Lora","CET Study Kai","CET Study Serif","Microsoft YaHei UI",serif', ["Lora", "CET Study Kai", "CET Study Serif", "Microsoft YaHei UI"]),
        "sourceserif_serif": ("Source Serif 4 + 思源宋体", '"Source Serif 4","CET Study Serif","CET Study Sans","Microsoft YaHei UI",serif', ["Source Serif 4", "CET Study Serif", "CET Study Sans", "Microsoft YaHei UI"]),
        "literata_serif": ("Literata + 思源宋体", '"Literata","CET Study Serif","CET Study Sans","Microsoft YaHei UI",serif', ["Literata", "CET Study Serif", "CET Study Sans", "Microsoft YaHei UI"]),
    },
    "reading": {
        "newsreader_kai": ("Newsreader + 霞鹜文楷", '"Newsreader","CET Study Kai","CET Study Serif","Microsoft YaHei UI",serif', ["Newsreader", "CET Study Kai", "CET Study Serif", "Microsoft YaHei UI"]),
        "literata_noto": ("Literata + 思源黑体（电子书）", '"Literata","CET Study Sans","Microsoft YaHei UI",serif', ["Literata", "CET Study Sans", "Microsoft YaHei UI"]),
        "sourceserif_kai": ("Source Serif 4 + 霞鹜文楷", '"Source Serif 4","CET Study Kai","CET Study Serif","Microsoft YaHei UI",serif', ["Source Serif 4", "CET Study Kai", "CET Study Serif", "Microsoft YaHei UI"]),
        "lora_kai": ("Lora + 霞鹜文楷", '"Lora","CET Study Kai","CET Study Serif","Microsoft YaHei UI",serif', ["Lora", "CET Study Kai", "CET Study Serif", "Microsoft YaHei UI"]),
        "plex_noto": ("IBM Plex Sans + 思源黑体（无衬线）", '"IBM Plex Sans","CET Study Sans","Microsoft YaHei UI",sans-serif', ["IBM Plex Sans", "CET Study Sans", "Microsoft YaHei UI"]),
    },
    "mono": {
        "plex_mono": ("IBM Plex Mono", '"IBM Plex Mono","CET Study Sans","Consolas",monospace', ["IBM Plex Mono", "CET Study Sans", "Consolas"]),
        "jetbrains_mono": ("JetBrains Mono", '"JetBrains Mono","CET Study Sans","Consolas",monospace', ["JetBrains Mono", "CET Study Sans", "Consolas"]),
        "system_mono": ("Consolas（系统等宽）", '"Consolas","CET Study Sans",monospace', ["Consolas", "CET Study Sans"]),
    },
}


def active_preset(preset=None):
    if preset and preset in THEME_PRESETS:
        return preset
    app = QApplication.instance()
    stored = app.property("cetThemePreset") if app is not None else None
    return stored if stored in THEME_PRESETS else "oxford"


def theme_colors(dark=None, preset=None):
    app = QApplication.instance()
    if dark is None:
        dark = bool(app.property("cetDarkTheme")) if app is not None else False
    scheme = THEME_PRESETS[active_preset(preset)]
    return dict(scheme["dark" if dark else "light"])


def resolved_fonts(preset=None, overrides=None):
    scheme = THEME_PRESETS[active_preset(preset)]
    if overrides is None:
        app = QApplication.instance()
        raw = app.property("cetFontConfig") if app is not None else None
        overrides = raw if isinstance(raw, dict) else {}
    out = {}
    for role, default_key in scheme["fonts"].items():
        choices = FONT_OPTIONS[role]
        selected_key = overrides.get(role) or default_key
        if selected_key not in choices:
            selected_key = default_key
        _, css_stack, families = choices[selected_key]
        out[role] = css_stack
        out[f"{role}_families"] = list(families)
    return out


UI_DENSITIES = {
    "compact": {
        "label": "紧凑 · 更多信息",
        "base_font": 13,
        "title_font": 24,
        "heading_font": 16,
        "btn_pad_v": 5,
        "btn_pad_h": 12,
        "nav_pad_v": 6,
        "input_pad_v": 5,
        "radius": 13,
        "sidebar_width": 210,
    },
    "standard": {
        "label": "标准 · 推荐平衡",
        "base_font": 14,
        "title_font": 28,
        "heading_font": 17,
        "btn_pad_v": 7,
        "btn_pad_h": 15,
        "nav_pad_v": 8,
        "input_pad_v": 7,
        "radius": 16,
        "sidebar_width": 226,
    },
    "relaxed": {
        "label": "宽松 · 舒适阅读",
        "base_font": 15,
        "title_font": 30,
        "heading_font": 18,
        "btn_pad_v": 9,
        "btn_pad_h": 18,
        "nav_pad_v": 10,
        "input_pad_v": 9,
        "radius": 18,
        "sidebar_width": 242,
    },
}


def stylesheet(dark, preset=None, fonts=None, density=None):
    font_map = resolved_fonts(preset, fonts)
    if density not in UI_DENSITIES:
        app = QApplication.instance()
        stored = app.property("cetUiDensity") if app is not None else None
        density = stored if stored in UI_DENSITIES else "standard"
    spec = UI_DENSITIES[density]
    return """
    QWidget {{ background:{bg}; color:{ink}; font-family:{font_ui}; font-size:{base_font}px; }}
    QMainWindow, QDialog, QScrollArea {{ background:{bg}; }}
    QMenuBar {{ background:{nav}; color:{ink_soft}; border-bottom:1px solid {border}; padding:2px 8px; spacing:4px; }}
    QMenuBar::item {{ background:transparent; padding:5px 10px; border-radius:8px; }}
    QMenuBar::item:selected {{ background:{hover}; color:{ink}; }}
    QMenuBar::item:pressed {{ background:{selected}; color:{accent}; }}
    QFrame#Sidebar {{ background:{nav}; border:0; border-right:1px solid {border}; }}
    QStatusBar {{ background:{nav}; border-top:1px solid {border}; padding:2px 10px; }}
    QStatusBar::item {{ border:0; }}
    QFrame#Flat {{ background:transparent; border:0; }}
    QFrame#Card, QFrame#Panel, QFrame#SidePanel, QFrame#FocusPanel {{
        background:{sheet}; border:1px solid {border}; border-radius:{radius}px;
    }}
    QFrame#Flashcard {{
        background:{sheet}; border:1.5px solid {selected_border}; border-radius:20px;
    }}
    QFrame#HeroCard {{
        background:{selected}; border:1px solid {selected_border}; border-radius:16px;
    }}
    QFrame#TourCard {{
        background:{sheet}; border:2px solid {accent}; border-radius:18px;
    }}
    QFrame#AudioShelf {{
        background:{faint}; border:1px solid {border}; border-radius:14px;
    }}
    QFrame#ComposerCard {{
        background:{sheet}; border:1px solid {border_strong}; border-radius:18px;
    }}
    QFrame#SegmentTrack {{
        background:{faint}; border:1px solid {border}; border-radius:14px;
    }}
    QFrame#Divider {{ background:{border}; border:0; }}
    QLabel {{ background:transparent; }}
    QLabel#Brand {{ font-family:{font_display}; font-size:20px; font-weight:700; color:{ink}; }}
    QLabel#BrandSub {{ font-family:{font_mono}; font-size:11.5px; color:{mute}; }}
    QLabel#Title {{ font-family:{font_display}; font-size:{title_font}px; font-weight:700; color:{ink}; }}
    QLabel#FocusTitle {{ font-family:{font_display}; font-size:21px; font-weight:700; color:{ink}; }}
    QLabel#Heading {{ font-family:{font_display}; font-size:{heading_font}px; font-weight:700; color:{ink}; }}
    QLabel#RowTitle {{ font-size:15px; font-weight:700; color:{ink}; }}
    QLabel#Display {{ font-family:{font_display}; font-size:36px; font-weight:700; color:{ink}; }}
    QLabel#VocabularyWord {{ font-family:{font_display}; font-size:48px; font-weight:700; color:{ink}; }}
    QLabel#Metric {{ font-family:{font_mono}; font-size:26px; font-weight:700; color:{ink}; }}
    QLabel#QuestionStem {{ font-family:{font_reading}; font-size:16px; font-weight:700; color:{ink}; }}
    QLabel#NavGroup {{ color:{mute}; font-size:11px; font-weight:700; padding-left:10px; }}
    QLabel#Muted {{ color:{mute}; font-size:13px; }}
    QLabel#Kicker {{ color:{accent}; font-size:13px; font-weight:700; }}
    QLabel#PillBadge {{
        color:{accent}; background:{selected}; border:1px solid {selected_border};
        border-radius:11px; padding:3px 10px; font-size:12px; font-weight:600;
    }}
    QLabel#TourDirBadge {{
        color:{accent}; background:{selected}; border:1px solid {selected_border};
        border-radius:10px; padding:3px 10px; font-size:12px; font-weight:700;
    }}
    QLabel#PhoneticsBadge {{
        font-family:{font_mono}; font-size:13.5px; color:{mute};
        background:{faint}; border:1px solid {border}; border-radius:10px; padding:3px 12px;
    }}
    QLabel#VerdictBanner {{
        background:{faint}; border:1px solid {border}; border-radius:12px;
        padding:8px 13px; font-size:13.5px; font-weight:700; color:{accent};
    }}
    QLabel#VerdictBanner[state="correct"] {{
        background:{success_bg}; border-color:{success}; color:{success};
    }}
    QLabel#VerdictBanner[state="wrong"] {{
        background:{danger_bg}; border-color:{danger}; color:{danger};
    }}
    QLabel#ContextQuote {{
        font-family:{font_reading}; background:{faint}; border:1px solid {border}; border-radius:12px;
        padding:10px 14px; color:{ink_soft}; font-size:14px;
    }}
    QLabel#MonoLabel {{
        font-family:{font_mono}; font-size:13px; color:{mute};
    }}

    QPushButton {{
        border:1px solid {border_strong}; background:{sheet}; color:{ink};
        border-radius:11px; padding:{btn_pad_v}px {btn_pad_h}px; min-height:20px; font-weight:400;
    }}
    QPushButton:hover {{ background:{hover_card}; border-color:{border_strong}; }}
    QPushButton:focus {{ border-color:{focus}; }}
    QPushButton:pressed {{ background:{hover}; border-color:{focus}; }}
    QPushButton:disabled {{ color:{disabled}; background:{faint}; border-color:{border}; }}

    QPushButton#Primary {{
        color:{on}; background:{accent}; border-color:{accent}; font-weight:700;
    }}
    QPushButton#Primary:hover {{ background:{accent_hover}; border-color:{accent_hover}; }}
    QPushButton#Primary:pressed {{ background:{press}; border-color:{press}; }}
    QPushButton#Primary:focus {{ border-color:{focus}; }}
    QPushButton#Primary:disabled {{ color:{disabled}; background:{faint}; border-color:{border}; }}

    QPushButton#Segment {{
        background:transparent; border:1px solid transparent; border-radius:11px;
        padding:5px 14px; min-height:18px; color:{mute}; font-weight:400;
    }}
    QPushButton#Segment:hover {{ color:{ink}; background:{hover}; }}
    QPushButton#Segment:checked {{
        color:{ink}; background:{sheet}; border-color:{border}; font-weight:700;
    }}
    QPushButton#Segment:focus {{ border-color:{focus}; }}

    QPushButton#AccentSoft {{
        color:{accent}; background:{selected}; border:1px solid {selected_border}; font-weight:700;
    }}
    QPushButton#AccentSoft:hover {{ background:{hover}; border-color:{accent}; }}
    QPushButton#AccentSoft:disabled {{ color:{disabled}; background:{faint}; border-color:{border}; }}

    QPushButton#MiniAction {{
        color:{accent}; background:{sheet}; border:1px solid {selected_border};
        border-radius:11px; padding:6px 12px; min-height:20px; font-size:13px; font-weight:600;
    }}
    QPushButton#MiniAction:hover {{ background:{selected}; border-color:{accent}; }}
    QPushButton#MiniAction:pressed {{ background:{hover}; border-color:{focus}; }}
    QPushButton#MiniAction:disabled {{ color:{disabled}; background:{faint}; border-color:{border}; }}

    QPushButton#Quiet {{
        color:{accent}; background:transparent; border-color:transparent; border-radius:11px; font-weight:400;
        padding:6px 12px;
    }}
    QPushButton#Quiet:hover {{ background:{hover}; }}
    QPushButton#Quiet:focus {{ border-color:{focus}; }}
    QPushButton#Quiet:disabled {{ color:{disabled}; background:transparent; }}

    QPushButton#Nav {{
        text-align:left; border:1px solid transparent; border-radius:11px;
        padding:{nav_pad_v}px 12px; min-height:18px; background:transparent; color:{ink_soft}; font-weight:400;
    }}
    QPushButton#Nav:hover {{ background:{hover}; color:{ink}; }}
    QPushButton#Nav:focus {{ border-color:{focus}; }}
    QPushButton#Nav[active="true"] {{
        color:{accent}; background:{selected}; border:1px solid {selected_border};
        border-left:3px solid {accent}; padding-left:10px; font-weight:700;
    }}
    QPushButton::menu-indicator {{ image:none; width:0; }}

    QMenu {{
        background:{sheet}; border:1px solid {border_strong}; border-radius:14px; padding:6px;
    }}
    QMenu::item {{
        padding:8px 20px 8px 14px; border-radius:9px; color:{ink};
    }}
    QMenu::item:selected {{ background:{selected}; color:{accent}; }}
    QMenu::item:disabled {{ color:{disabled}; }}
    QMenu::separator {{ height:1px; background:{border}; margin:4px 8px; }}

    QLineEdit, QTextEdit, QPlainTextEdit, QListWidget, QTableWidget, QSpinBox {{
        background:{sheet}; border:1px solid {border_strong}; border-radius:12px; padding:{input_pad_v}px 11px;
        color:{ink}; selection-background-color:{selected}; selection-color:{ink};
    }}
    QTextEdit#ChatTranscript {{
        background:{sheet}; border:1px solid {border}; border-radius:16px; padding:0;
    }}
    QPlainTextEdit#ChatPrompt {{
        border:0; background:transparent; padding:4px;
    }}
    QPlainTextEdit#StudioEditor {{
        font-family:{font_reading}; font-size:17px; padding:14px; border-radius:14px;
    }}
    QTextEdit#CardMeaning {{
        font-family:{font_reading}; background:transparent; border:0; padding:4px; font-size:17px; color:{ink_soft};
    }}
    QFrame#ChoicePopupContainer {{ background:transparent; border:0; }}
    QListView#ChoicePopupList {{
        background:{sheet}; border:1px solid {border_strong}; border-radius:14px; padding:6px; outline:0;
    }}
    QScrollArea#AnswerOptions, QWidget#AnswerContent, QRadioButton {{ background:{sheet}; }}
    QFrame#AnswerChoice {{
        background:{sheet}; border:1.5px solid {border}; border-radius:14px;
    }}
    QFrame#AnswerChoice:hover {{ background:{hover_card}; border-color:{border_strong}; }}
    QFrame#AnswerChoice[chosen="true"] {{
        background:{selected}; border-color:{accent};
    }}
    QFrame#AnswerChoice[verdict="correct"] {{
        background:{success_bg}; border-color:{success};
    }}
    QFrame#AnswerChoice[verdict="wrong"] {{
        background:{danger_bg}; border-color:{danger};
    }}
    QRadioButton#OptionLetter {{
        font-family:{font_mono}; background:{faint}; border:1px solid {border};
        border-radius:9px; padding:4px 9px; font-weight:700; color:{accent};
    }}
    QRadioButton#OptionLetter[state="chosen"] {{
        background:{accent}; border-color:{accent}; color:{on};
    }}
    QRadioButton#OptionLetter[state="correct"] {{
        background:{success}; border-color:{success}; color:{on};
    }}
    QRadioButton#OptionLetter[state="wrong"] {{
        background:{danger}; border-color:{danger}; color:{on};
    }}
    QRadioButton#OptionLetter::indicator {{ image:none; width:0; height:0; border:0; }}
    QRadioButton#OptionLetter:focus {{ color:{accent}; }}
    QLineEdit:focus, QTextEdit:focus, QPlainTextEdit:focus, QSpinBox:focus {{ border-color:{accent}; }}
    QPlainTextEdit#ChatPrompt:focus {{ border:0; }}

    QCheckBox {{ background:transparent; spacing:8px; color:{ink}; }}
    QCheckBox:disabled {{ color:{disabled}; }}

    QTableWidget {{ gridline-color:{border}; border-radius:14px; padding:0; }}
    QTableWidget::item {{ border-bottom:1px solid {border}; padding:5px 10px; }}
    QTableWidget::item:selected {{ background:{selected}; color:{ink}; }}
    QHeaderView::section {{
        background:{faint}; color:{mute}; font-weight:700; font-size:12.5px;
        padding:10px; border:0; border-bottom:1px solid {border};
    }}

    QTabWidget::pane {{ border:0; border-top:1px solid {border}; background:{bg}; }}
    QTabBar::tab {{
        background:transparent; color:{mute}; border:0; border-bottom:2px solid transparent;
        padding:10px 16px; font-weight:400;
    }}
    QTabBar::tab:hover {{ color:{ink}; background:{hover}; }}
    QTabBar::tab:focus {{ border-bottom-color:{focus}; }}
    QTabBar::tab:selected {{ border-bottom-color:{accent}; color:{accent}; font-weight:700; }}

    QListWidget::item {{ padding:7px 10px; border-radius:9px; }}
    QListWidget::item:selected {{ background:{selected}; color:{accent}; }}
    QListWidget#AnswerGrid {{ font-family:{font_mono}; border:0; padding:1px; background:{sheet}; }}
    QListWidget#AnswerGrid::item {{
        padding:2px; margin:2px; border:1px solid {border}; border-radius:9px; color:{ink};
    }}
    QListWidget#AnswerGrid::item:selected {{
        color:{accent}; border-color:{accent}; background:{selected}; font-weight:700;
    }}
    QRadioButton {{ padding:9px 5px; }}
    QProgressBar {{ border:0; background:{border}; height:8px; border-radius:4px; color:{ink}; }}
    QProgressBar::chunk {{ background:{accent}; border-radius:4px; }}
    QProgressBar#WeakBar::chunk {{ background:{weak}; }}
    QSlider {{ background:transparent; }}
    QSlider::groove:horizontal {{ border:0; height:5px; background:{border}; border-radius:2px; }}
    QSlider::sub-page:horizontal {{ background:{accent}; border-radius:2px; }}
    QSlider::handle:horizontal {{ margin:-5px 0; width:14px; height:14px; background:{accent}; border-radius:7px; }}
    QScrollBar:vertical {{ background:transparent; width:8px; margin:4px 0; }}
    QScrollBar::handle:vertical {{ background:{border_strong}; min-height:24px; border-radius:4px; }}
    QScrollBar::handle:vertical:hover {{ background:{mute}; }}
    QScrollBar::add-line:vertical, QScrollBar::sub-line:vertical,
    QScrollBar::add-page:vertical, QScrollBar::sub-page:vertical {{ background:transparent; height:0; }}
    QScrollBar:horizontal {{ background:transparent; height:8px; margin:0 4px; }}
    QScrollBar::handle:horizontal {{ background:{border_strong}; min-width:24px; border-radius:4px; }}
    QScrollBar::handle:horizontal:hover {{ background:{mute}; }}
    QScrollBar::add-line:horizontal, QScrollBar::sub-line:horizontal,
    QScrollBar::add-page:horizontal, QScrollBar::sub-page:horizontal {{ background:transparent; width:0; }}
    QSplitter::handle {{ background:{bg}; width:8px; }}
    """.format(
        **theme_colors(dark, preset),
        **spec,
        font_ui=font_map["ui"],
        font_display=font_map["display"],
        font_reading=font_map["reading"],
        font_mono=font_map["mono"],
    )


def clean_cjk_spaces(text):
    if not isinstance(text, str):
        return ""
    return _CJK_INNER_SPACE_RE.sub(r"\1", text.replace("\r\n", "\n").replace("\r", "\n"))


def join_pdf_lines(text):
    """Reflow PDF-wrapped line endings within a single paragraph block."""
    lines = [line.strip() for line in clean_cjk_spaces(text).split("\n") if line.strip()]
    result = ""
    for line in lines:
        if not result:
            result = line
            continue
        prev = result[-1]
        nxt = line[0]
        if prev == "-":
            result += line
        elif _CJK_CHAR_RE.search(prev) and _CJK_CHAR_RE.search(nxt):
            result += line
        else:
            result += " " + line
    return re.sub(r"[ \t]{2,}", " ", _CJK_INNER_SPACE_RE.sub(r"\1", result))


def reflow_prose(text):
    """Reflow paragraphs separated by blank lines while preserving paragraph labels."""
    if not isinstance(text, str):
        return ""
    normalized = clean_cjk_spaces(text)
    paragraphs = []
    for raw_block in re.split(r"\n\s*\n", normalized):
        stripped = raw_block.strip()
        if not stripped:
            continue
        lines = stripped.splitlines()
        # Keep short standalone paragraph labels (e.g. "[A]", "P1") on their own line if present
        if len(lines) >= 2 and re.match(r"^(?:\[[A-Za-z0-9]+\]|P\d+)$", lines[0].strip()):
            head = lines[0].strip()
            body = join_pdf_lines("\n".join(lines[1:]))
            paragraphs.append(f"{head}\n{body}" if body else head)
        else:
            paragraphs.append(join_pdf_lines(stripped))
    return "\n\n".join(paragraphs)


def format_subjective_prompt(text, section):
    """Split paper source tag, Directions instructions, and body prose cleanly."""
    if not isinstance(text, str):
        return ""
    lines = clean_cjk_spaces(text).split("\n")
    parts = []
    if lines and re.match(r"^\s*真题卷", lines[0]):
        source = lines.pop(0).strip()
        if source:
            parts.append(source)
    if section == "translation":
        body_start = next(
            (idx for idx, line in enumerate(lines) if re.match(r'^[\s“「（(《]*[\u3400-\u9fff]', line)),
            -1,
        )
        if body_start > 0:
            instr = reflow_prose("\n".join(lines[:body_start]))
            body = reflow_prose("\n".join(lines[body_start:]))
            if instr:
                parts.append(instr)
            if body:
                parts.append(body)
            return "\n\n".join(parts)
    rest = reflow_prose("\n".join(lines))
    if rest:
        parts.append(rest)
    return "\n\n".join(parts)


def block_text(value, reflow=False, section=""):
    if value is None:
        return ""
    if isinstance(value, str):
        stripped = value.strip()
        if not stripped:
            return ""
        if reflow:
            if section in {"writing", "translation"}:
                return format_subjective_prompt(stripped, section)
            return reflow_prose(stripped)
        return clean_cjk_spaces(stripped)
    if isinstance(value, (int, float)):
        return str(value)
    if isinstance(value, list):
        sep = "\n\n" if reflow else "\n"
        return sep.join(filter(None, (block_text(item, reflow=reflow, section=section) for item in value)))
    if isinstance(value, dict):
        if any(k in value for k in ("en", "cn", "text")):
            prefix = " · ".join(str(value[k]) for k in ("speaker", "label") if value.get(k))
            body = "\n".join(
                clean_cjk_spaces(str(value[k]).strip()) if not reflow else reflow_prose(str(value[k]))
                for k in ("text", "en", "cn") if value.get(k)
            )
            return (prefix + "\n" + body).strip() if prefix else body
        return "\n".join(
            block_text(item, reflow=reflow, section=section)
            for item in value.values() if isinstance(item, (str, list, dict))
        )
    return ""


def material_for(session, question):
    by_paper = session.get("sections_by_paper") or {}
    sections = by_paper.get(question.get("paper_key"), session.get("sections") or {})
    part = sections.get(question.get("section"), {})
    return part.get(question.get("group_key")) or part.get("main") or next(iter(part.values()), {})


def aligned_translation(text):
    if not isinstance(text, str):
        return ""
    text = re.split(r"题目\s*与\s*逐题解析", text.replace("\r", ""))[0]
    labels = list(re.finditer(r"^P(\d+)\s+(?=[A-Za-z“‘\"\d(])", text, re.M))
    if not labels or any(int(marker[1]) != index for index, marker in enumerate(labels, 1)):
        return ""
    output = []
    for i, marker in enumerate(labels):
        block = text[marker.end():(labels[i + 1].start() if i + 1 < len(labels) else len(text))]
        block = re.sub(r"\bQuestions\s+\d+\s+(?:to|and)\s+\d+\s+are\s+based\s+on\s+the\s+following\s+passage\.?", "", block, flags=re.I)
        lines = [line.strip() for line in block.splitlines() if line.strip()]
        split = None
        for index, line in enumerate(lines):
            if re.match(r"^[\u3400-\u9fff\s]+[)）]", line):
                continue
            plain = re.sub(r"[（(][^()（）]*[）)]", "", line)
            han = re.findall(r"[\u3400-\u9fff]", plain)
            if re.match(r'^[\s“"「『（(]*[\u3400-\u9fff]', line) or len(han) / max(len(plain.replace(" ", "")), 1) > .2:
                split = index
                break
        if split is None:
            return ""
        output.append(f"第 {i + 1} 段\n" + "\n".join(lines[:split]) + "\n\n" + "\n".join(lines[split:]))
    return "\n\n".join(output)


def material_text(material, section, references=False):
    content = material.get("content") or {}
    blocks = [
        block_text(material.get("directions"), reflow=True),
        block_text(content.get("title")),
    ]
    if section == "listening":
        groups = content.get("groups") or []
        if not references:
            blocks.append("请听录音作答。交卷后可查看录音原文和译文。")
        for index, group in enumerate(groups):
            if not isinstance(group, dict):
                continue
            blocks.append(f"篇目 {index + 1} · 第 {group.get('from', '—')}–{group.get('to', '—')} 题")
            if references:
                blocks.append(block_text(group.get("lines")))
    else:
        prose_fields = ("prompt", "passage", "passage2", "passages", "paragraphs", "texts", "instructions", "prose")
        for name in ("prompt", "passage", "passage2", "passages", "paragraphs", "texts", "sentences",
                     "instructions", "prose", "options"):
            if content.get(name):
                blocks.append(block_text(content[name], reflow=(name in prose_fields), section=section))
        if content.get("labeled_paragraphs"):
            blocks.append(block_text(content["labeled_paragraphs"], reflow=True, section=section))
        if content.get("chain"):
            blocks.append(" → ".join(str(slot.get("given") or f"〔{slot.get('question', '')}〕")
                                     for slot in content["chain"] if isinstance(slot, dict)))
        word_bank = content.get("word_bank") or []
        if word_bank:
            blocks.append("词库\n" + "   ".join(f"{word.get('key', '')}  {word.get('text', '')}" for word in word_bank))
    if references:
        translation = material.get("translation") or {}
        aligned = aligned_translation(translation.get("passage_translation")) if section in {"reading1", "reading2"} else ""
        ref = ((("中英对照" if aligned else "参考译文"), aligned or content.get("reference_translation") or translation.get("passage_translation")),
               ("文章段落译文", content.get("reference_paragraphs") or translation.get("paragraph_translations")),
               ("参考范文", content.get("model_essay")),
               ("范文译文", content.get("model_essay_cn")),
               ("句子精讲", content.get("sentence_insights")))
        blocks.extend(title + "\n" + block_text(value) for title, value in ref if value)
        if section == "listening" and content.get("transcript"):
            blocks.append("听力原文\n" + block_text(content["transcript"]))
    return re.sub(r"__\((\d+)\)__", r"〔\1〕", "\n\n".join(filter(None, blocks))) or "本题暂无附加材料。"


READING_SCALES = {"compact": ("紧凑", .875, .9), "normal": ("标准", 1, 1), "large": ("舒阔", 1.19, 1.08)}


def reading_scale_choice(value="normal"):
    control = ChoiceBox()
    control.setAccessibleName("阅读字号")
    for key, (name, _, _) in READING_SCALES.items():
        control.addItem(name, key)
    control.setCurrentIndex(control.findData(value))
    return control


def scale_editing_document(editor, scale):
    """Apply paragraph spacing without replacing the draft or moving the insertion point."""
    _, size, line = READING_SCALES[scale]
    editor.setStyleSheet(f"font-size: {round(16 * size)}px;")
    cursor = QTextCursor(editor.document())
    cursor.select(QTextCursor.SelectionType.Document)
    spacing = QTextBlockFormat()
    spacing.setLineHeight(round(135 * line), QTextBlockFormat.LineHeightTypes.ProportionalHeight.value)
    cursor.mergeBlockFormat(spacing)


def set_reading_document(editor, text, dark=None, *, scale="normal"):
    """Populate a QTextEdit with editorial reading typography while keeping exact character offsets."""
    if dark is None:
        app = QApplication.instance()
        dark = bool(app.property("cetDarkTheme")) if app is not None else False
    colors = theme_colors(dark)
    _, size, line_scale = READING_SCALES[scale]

    doc = editor.document()
    doc.clear()
    doc.setDocumentMargin(20)
    cursor = QTextCursor(doc)

    fonts = resolved_fonts()
    base_font = QFont(fonts["reading_families"][0], 11)
    base_font.setFamilies(fonts["reading_families"])
    base_font.setPixelSize(round(16 * size))

    body_char = QTextCharFormat()
    body_char.setFont(base_font)
    body_char.setForeground(QColor(colors["ink"]))

    meta_char = QTextCharFormat()
    meta_font = QFont(fonts["ui_families"][0], 10)
    meta_font.setFamilies(fonts["ui_families"])
    meta_font.setPixelSize(round(13 * size))
    meta_char.setFont(meta_font)
    meta_char.setForeground(QColor(colors["mute"]))

    dir_char = QTextCharFormat()
    dir_font = QFont(fonts["reading_families"][0], 10)
    dir_font.setFamilies(fonts["reading_families"])
    dir_font.setPixelSize(round(13.5 * size))
    dir_font.setItalic(True)
    dir_char.setFont(dir_font)
    dir_char.setForeground(QColor(colors["mute"]))

    heading_char = QTextCharFormat()
    heading_font = QFont(fonts["display_families"][0], 11)
    heading_font.setFamilies(fonts["display_families"])
    heading_font.setPixelSize(round(15.5 * size))
    heading_font.setWeight(QFont.Weight.Bold)
    heading_char.setFont(heading_font)
    heading_char.setForeground(QColor(colors["accent"]))

    lines = (text or "").split("\n")
    for idx, line in enumerate(lines):
        stripped = line.strip()
        is_meta = idx == 0 and stripped.startswith("真题卷")
        is_directions = stripped.startswith("Directions:")
        is_heading = (
            stripped in _READING_HEADING_LINES
            or bool(re.match(r"^(?:第\s+\d+\s+段|篇目\s+\d+\s+·\s+)", stripped))
        )

        block_fmt = QTextBlockFormat()
        if not stripped:
            block_fmt.setLineHeight(round(90 * line_scale), QTextBlockFormat.LineHeightTypes.ProportionalHeight.value)
            block_fmt.setTopMargin(0)
            block_fmt.setBottomMargin(0)
        elif is_meta:
            block_fmt.setLineHeight(round(150 * line_scale), QTextBlockFormat.LineHeightTypes.ProportionalHeight.value)
            block_fmt.setTopMargin(0)
            block_fmt.setBottomMargin(2)
        elif is_directions:
            block_fmt.setLineHeight(round(155 * line_scale), QTextBlockFormat.LineHeightTypes.ProportionalHeight.value)
            block_fmt.setTopMargin(0)
            block_fmt.setBottomMargin(4)
        elif is_heading:
            block_fmt.setLineHeight(round(150 * line_scale), QTextBlockFormat.LineHeightTypes.ProportionalHeight.value)
            block_fmt.setTopMargin(8 if idx > 0 else 0)
            block_fmt.setBottomMargin(3)
        else:
            block_fmt.setLineHeight(round(172 * line_scale), QTextBlockFormat.LineHeightTypes.ProportionalHeight.value)
            block_fmt.setTopMargin(0)
            block_fmt.setBottomMargin(4)

        if idx == 0:
            cursor.setBlockFormat(block_fmt)
        else:
            cursor.insertBlock(block_fmt)

        fmt = meta_char if is_meta else dir_char if is_directions else heading_char if is_heading else body_char
        if line:
            cursor.insertText(line, fmt)

    cursor.movePosition(QTextCursor.MoveOperation.Start)
    editor.setTextCursor(cursor)


def question_options(question, material):
    options = question.get("options") or []
    content = material.get("content") or {}
    if not options and content.get("shared_options"):
        options = content["shared_options"]
    if not options and content.get("variant") == "ordering" and content.get("labeled_paragraphs"):
        given = set(content.get("given", []))
        options = [{"key": row["label"].strip("[]"), "text": "对应段落"}
                   for row in content["labeled_paragraphs"]
                   if row.get("label") and row["label"].strip("[]") not in given]
    if not options and question.get("section") == "matching" and content.get("options"):
        options = content["options"]
    if not options and question.get("qtype") == "blank":
        options = content.get("word_bank") or []
    if not options and question.get("qtype") == "match":
        options = [{"key": block.get("label", "").strip("[]"), "text": "对应段落"}
                   for block in content.get("paragraphs", []) if isinstance(block, dict)]
    return [(item.get("key", ""), item.get("text", "")) for item in options
            if isinstance(item, dict) and item.get("key")]


def opened_file(path):
    from PySide6.QtCore import QUrl
    from PySide6.QtGui import QDesktopServices
    return QDesktopServices.openUrl(QUrl.fromLocalFile(str(Path(path).resolve())))
