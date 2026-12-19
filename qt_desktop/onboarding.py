"""Interactive spotlight & directional-arrow welcome guide for 素笺研习 · Verba Folio."""

from PySide6.QtCore import QEasingCurve, QPoint, QPointF, QRect, QRectF, QTimer, QVariantAnimation, Qt
from PySide6.QtGui import QColor, QPainter, QPainterPath, QPen, QPolygonF
from PySide6.QtWidgets import (
    QApplication,
    QDialog,
    QFrame,
    QGraphicsDropShadowEffect,
    QHBoxLayout,
    QLabel,
    QProgressBar,
    QScrollArea,
    QStackedWidget,
    QVBoxLayout,
    QWidget,
)

from runtime import EXAMS
from sync_help import SyncHelp, WEB_SYNC_URL, open_url
from ui import ChoiceBox, box, button, label, opened_file, theme_colors, toolbar

GUIDE_VERSION = 1
PREF_KEY = "onboarding_version"
CONTENT_RELEASE_URL = "https://github.com/dkvkvk/verba-folio/releases/tag/cet-content-v1.5.0"

_ARROW_SIZE = 14
_CARD_GAP = 17
_SPOT_PAD = 7
_EDGE_MARGIN = 18


def guide_pending(prefs):
    return int(prefs.get(PREF_KEY) or 0) < GUIDE_VERSION


def mark_guide_seen(window):
    window.prefs[PREF_KEY] = GUIDE_VERSION
    window.save_prefs()


class WelcomeGuide(QDialog):
    """Interactive step-by-step spotlight tour with directional arrows over real UI widgets.

    Reopen at any time from 今日日课 → 使用指引 or 书斋设置 → 关于与更新 → 使用指引.
    """

    def __init__(self, window):
        super().__init__(window)
        self.window = window
        self.next_action = None
        self._spotlight_rect = None
        self._display_spot = None
        self._arrow_side = None
        self._arrow_tip = None
        self._pulse_phase = 0
        self._glide_anim = None
        self._pulse_timer = QTimer(self, interval=40)
        self._pulse_timer.timeout.connect(self._tick_pulse)
        self._step_defs = (
            dict(
                title="第一步 · 先选你的目标考试",
                body="在这里切换四级、六级、考研或自定义 ESQ 题库。全站真题、听力、词卡和学情统计都会自动同步切换。",
                placement="right",
                target=self._target_exam,
            ),
            dict(
                title="第二步 · 每天从「智能一轮」开始",
                body="不想纠结今天先学什么？任选 10 / 15 / 20 分钟，软件会自动串起「词卡温故 → 错题小练 → 阅读或写译」一整轮。",
                placement="bottom",
                target=self._target_round,
            ),
            dict(
                title="第三步 · 真题文库与离线题库",
                body="背单词开箱即用；做真题前准备一次题库即可完全离线刷卷、划词记笔记与限时模考。下方可直接下载或导入本地包。",
                placement="right",
                target=lambda: self._target_nav("papers"),
            ),
            dict(
                title="第四步 · 拾词温故与听音辨微",
                body="左侧「拾词温故」提供离线间隔词卡与熟词僻义；「听音辨微」支持整套听力倍速、篇目跳转与 A–B 逐句精听。",
                placement="right",
                target=lambda: self._target_nav("words", "listening"),
            ),
            dict(
                title="第五步 · 写译专项与错题拾遗",
                body="「写译专项」可计时写作并五维自评；「错题拾遗」汇总错题、错因标签、收藏与划词标记，支持定向重练。",
                placement="right",
                target=lambda: self._target_nav("studio", "review"),
            ),
            dict(
                title="第六步 · 主题外观与多端加密同步",
                body="在「书斋设置」可随时切换瓷白靛蓝 / 晴空碧青 / 温润暖纸配色，并通过加密备份、局域网或云端与手机/网页版互通。",
                placement="right",
                target=lambda: self._target_nav("settings"),
            ),
        )

        self.setObjectName("WelcomeTourOverlay")
        self.setWindowTitle("使用指引 · 素笺研习")
        self.setModal(True)
        self.setWindowFlags(Qt.WindowType.Dialog | Qt.WindowType.FramelessWindowHint)
        self.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground, True)
        self.setStyleSheet("QDialog#WelcomeTourOverlay { background: transparent; }")

        self._sync_overlay_geometry()

        self.card = QFrame(self)
        self.card.setObjectName("TourCard")
        self.card.setFixedWidth(452)
        shadow = QGraphicsDropShadowEffect(self.card)
        shadow.setBlurRadius(34)
        shadow.setOffset(0, 10)
        shadow.setColor(QColor(8, 15, 34, 92))
        self.card.setGraphicsEffect(shadow)

        card_layout = QVBoxLayout(self.card)
        card_layout.setContentsMargins(20, 18, 20, 16)
        card_layout.setSpacing(10)

        head = QHBoxLayout()
        head.setSpacing(8)
        self.dir_badge = label("", "TourDirBadge")
        self.kicker = label("", "Kicker")
        self.skip = button("跳过指引", self.reject, "Quiet")
        keep_space = self.skip.sizePolicy()
        keep_space.setRetainSizeWhenHidden(True)
        self.skip.setSizePolicy(keep_space)
        head.addWidget(self.dir_badge)
        head.addWidget(self.kicker)
        head.addStretch(1)
        head.addWidget(self.skip)
        card_layout.addLayout(head)

        self.progress = QProgressBar()
        self.progress.setRange(0, len(self._step_defs))
        self.progress.setTextVisible(False)
        self.progress.setFixedHeight(5)
        card_layout.addWidget(self.progress)

        self.title_label = label("", "Heading")
        self.body_label = label("", "Muted")
        card_layout.addWidget(self.title_label)
        card_layout.addWidget(self.body_label)

        self.pages = QStackedWidget()
        card_layout.addWidget(self.pages)

        self._build_step_extras()
        self._fit_stack_to_current()

        self.dots = QHBoxLayout()
        self.dots.setSpacing(5)
        self.dot_labels = []
        for _ in self._step_defs:
            dot = QLabel("●")
            dot.setAccessibleName("指引进度")
            self.dot_labels.append(dot)
            self.dots.addWidget(dot)

        self.back = button("上一步", lambda: self.show_step(self.pages.currentIndex() - 1))
        self.forward = button("下一步 →", self.advance, "Primary")
        self.forward.setDefault(True)
        footer = QHBoxLayout()
        footer.setSpacing(8)
        footer.addLayout(self.dots)
        footer.addStretch(1)
        footer.addWidget(self.back)
        footer.addWidget(self.forward)
        card_layout.addLayout(footer)

        if hasattr(self.window, "go") and getattr(self.window, "current", None) != "today":
            self.window.go("today")
        self.show_step(0)

    # ----- step extras -----------------------------------------------------------------------------------------
    def _build_step_extras(self):
        # Step 0: inline exam switcher
        p0, l0 = box("Flat", 0, 6)
        row_card, row_body = box("FocusPanel", 12, 6)
        row_body.addWidget(label("现在可直接选定考试范围：", "RowTitle"))
        self.exam_choice = ChoiceBox()
        self.exam_choice.setAccessibleName("指引中的考试范围")
        for key, name in EXAMS.items():
            if key != "esq":
                self.exam_choice.addItem(name, key)
        current = self.exam_choice.findData(self.window.exam)
        self.exam_choice.setCurrentIndex(current if current >= 0 else self.exam_choice.findData("cet6"))
        self.exam_choice.setFixedWidth(230)
        self.exam_choice.currentIndexChanged.connect(lambda _: self.apply_exam())
        row_body.addLayout(toolbar(self.exam_choice, None))
        l0.addWidget(row_card)
        self.pages.addWidget(p0)

        # Step 1: smart round hint
        p1, l1 = box("Flat", 0, 6)
        hint1, h1_body = box("FocusPanel", 12, 4)
        h1_body.addWidget(label("提示：所有记录都保存在本机，中途关闭也会自动续做。", "Muted"))
        l1.addWidget(hint1)
        self.pages.addWidget(p1)

        # Step 2: bank readiness + actions
        p2, l2 = box("Flat", 0, 6)
        bank_card, bank_body = box("FocusPanel", 12, 8)
        self.bank_status = label("", "Muted")
        bank_body.addWidget(self.bank_status)
        self.download = button("立即下载题库", self.start_download, "Primary")
        self.archive = button("本地素材包", self.window.choose_archive)
        self.esq = button("导入 ESQ", self.window.choose_esq)
        bank_body.addLayout(toolbar(self.download, self.archive, self.esq, None))
        bank_body.addLayout(toolbar(
            button("离线素材发布页 ↗", lambda: open_url(CONTENT_RELEASE_URL), "Quiet"),
            button("去真题文库 →", lambda: self.go_page("papers"), "Quiet"),
            None,
        ))
        l2.addWidget(bank_card)
        self.pages.addWidget(p2)

        # Step 3: words & listening quick jump
        p3, l3 = box("Flat", 0, 6)
        wl_card, wl_body = box("FocusPanel", 12, 6)
        wl_body.addWidget(label("听力录音会在第一次播放某套试卷时自动按套下载并离线缓存。", "Muted"))
        wl_body.addLayout(toolbar(
            button("去拾词温故 →", lambda: self.go_page("words"), "Quiet"),
            button("去听音辨微 →", lambda: self.go_page("listening"), "Quiet"),
            None,
        ))
        l3.addWidget(wl_card)
        self.pages.addWidget(p3)

        # Step 4: studio & review quick jump
        p4, l4 = box("Flat", 0, 6)
        sr_card, sr_body = box("FocusPanel", 12, 6)
        sr_body.addWidget(label("做题时选中英文句子可直接收藏、记笔记或加入单词本，复盘时一键跳回原题。", "Muted"))
        sr_body.addLayout(toolbar(
            button("去写译专项 →", lambda: self.go_page("studio"), "Quiet"),
            button("去错题拾遗 →", lambda: self.go_page("review"), "Quiet"),
            None,
        ))
        l4.addWidget(sr_card)
        self.pages.addWidget(p4)

        # Step 5: settings & sync quick actions
        p5, l5 = box("Flat", 0, 6)
        sync_card, sync_body = box("FocusPanel", 12, 8)
        sync_body.addWidget(label("随时可在今日日课右上角或「书斋设置 → 关于与更新」再次打开本指引。", "Muted"))
        sync_body.addLayout(toolbar(
            button("外观与配色", lambda: self.go_page("settings", 0), "Quiet"),
            button("云端同步", lambda: self.open_sync_dialog("cloud"), "Quiet"),
            button("数据互传帮助", lambda: SyncHelp(self, "overview", window=self.window).exec(), "Quiet"),
            None,
        ))
        sync_body.addLayout(toolbar(
            button("打开网页版 ↗", lambda: open_url(WEB_SYNC_URL), "Quiet"),
            button("打开数据目录", lambda: opened_file(self.window.content.profile), "Quiet"),
            None,
        ))
        l5.addWidget(sync_card)
        self.pages.addWidget(p5)

    # ----- target resolution -----------------------------------------------------------------------------------
    def _sync_overlay_geometry(self):
        if self.window is not None and self.window.width() > 0 and self.window.height() > 0:
            origin = self.window.mapToGlobal(QPoint(0, 0))
            self.setGeometry(origin.x(), origin.y(), self.window.width(), self.window.height())
        else:
            self.resize(960, 660)

    def _widget_rect_in_overlay(self, widget):
        if widget is None or not widget.isVisible():
            return None
        top_left = widget.mapToGlobal(QPoint(0, 0))
        local = self.mapFromGlobal(top_left)
        rect = QRect(local, widget.size())
        clipped = rect.intersected(self.rect().adjusted(4, 4, -4, -4))
        if clipped.isEmpty() or clipped.width() < 12 or clipped.height() < 12:
            return None
        return clipped

    def _target_exam(self):
        return self._widget_rect_in_overlay(getattr(self.window, "selector", None))

    def _target_round(self):
        today = getattr(self.window, "today", None)
        if today is not None:
            scroller = today.findChild(QScrollArea)
            if scroller is not None:
                scroller.verticalScrollBar().setValue(0)
            card = getattr(today, "round_card", None)
            rect = self._widget_rect_in_overlay(card)
            if rect is not None:
                return rect
        return self._target_nav("today")

    def _target_nav(self, *keys):
        nav_map = getattr(self.window, "navigation", {}) or {}
        combined = None
        for key in keys:
            rect = self._widget_rect_in_overlay(nav_map.get(key))
            if rect is not None:
                combined = rect if combined is None else combined.united(rect)
        return combined

    def _fit_stack_to_current(self):
        from PySide6.QtWidgets import QSizePolicy
        current = self.pages.currentWidget()
        for i in range(self.pages.count()):
            w = self.pages.widget(i)
            policy = QSizePolicy.Policy.Preferred if w is current else QSizePolicy.Policy.Ignored
            w.setSizePolicy(QSizePolicy.Policy.Expanding, policy)
            w.adjustSize()
        self.pages.updateGeometry()
        if current is not None:
            self.pages.setFixedHeight(current.sizeHint().height())

    def _tick_pulse(self):
        self._pulse_phase = (self._pulse_phase + 1) % 50
        self.update()

    def _compute_arrow_tip(self, card_x, card_y, cw, ch, spot_rect):
        if not self._arrow_side or spot_rect is None:
            return None
        cx = spot_rect.center().x()
        cy = spot_rect.center().y()
        if self._arrow_side == "left":
            return QPointF(card_x - _ARROW_SIZE, max(card_y + 28, min(card_y + ch - 28, cy)))
        if self._arrow_side == "bottom":
            return QPointF(max(card_x + 32, min(card_x + cw - 32, cx)), card_y + ch + _ARROW_SIZE)
        return QPointF(max(card_x + 32, min(card_x + cw - 32, cx)), card_y - _ARROW_SIZE)

    def _layout_card_and_arrow(self, placement):
        self._sync_overlay_geometry()
        self._fit_stack_to_current()
        self.card.adjustSize()
        cw = min(452, max(320, self.width() - 2 * _EDGE_MARGIN))
        self.card.setFixedWidth(cw)
        self.card.adjustSize()
        ch = self.card.sizeHint().height()
        self.card.resize(cw, ch)

        win_w, win_h = self.width(), self.height()
        spot = self._spotlight_rect
        prev_spot = self._display_spot
        prev_pos = self.card.pos()

        if spot is None:
            self._arrow_side = None
            self._arrow_tip = None
            self._display_spot = None
            self.dir_badge.setText("✦ 导览")
            x = max(_EDGE_MARGIN, (win_w - cw) // 2)
            y = max(_EDGE_MARGIN, (win_h - ch) // 2)
            self.card.move(int(x), int(y))
            return

        padded = spot.adjusted(-_SPOT_PAD, -_SPOT_PAD, _SPOT_PAD, _SPOT_PAD)
        cx = padded.center().x()
        cy = padded.center().y()

        chosen = placement
        if chosen == "right" and padded.right() + _CARD_GAP + cw + _EDGE_MARGIN > win_w:
            chosen = "bottom"
        if chosen == "bottom" and padded.bottom() + _CARD_GAP + ch + _EDGE_MARGIN > win_h:
            if padded.top() - _CARD_GAP - ch >= _EDGE_MARGIN:
                chosen = "top"
            elif padded.right() + _CARD_GAP + cw + _EDGE_MARGIN <= win_w:
                chosen = "right"

        if chosen == "right":
            x = min(win_w - cw - _EDGE_MARGIN, padded.right() + _CARD_GAP)
            y = max(_EDGE_MARGIN, min(win_h - ch - _EDGE_MARGIN, cy - ch // 2))
            self._arrow_side = "left"
            self.dir_badge.setText("← 指向左侧")
        elif chosen == "top":
            x = max(_EDGE_MARGIN, min(win_w - cw - _EDGE_MARGIN, cx - cw // 2))
            y = max(_EDGE_MARGIN, padded.top() - _CARD_GAP - ch)
            self._arrow_side = "bottom"
            self.dir_badge.setText("↓ 指向下方")
        else:
            x = max(_EDGE_MARGIN, min(win_w - cw - _EDGE_MARGIN, cx - cw // 2))
            y = min(win_h - ch - _EDGE_MARGIN, padded.bottom() + _CARD_GAP)
            self._arrow_side = "top"
            self.dir_badge.setText("↑ 指向上方")

        target_pos = QPoint(int(x), int(y))
        target_spot = QRectF(padded)
        if self._glide_anim is not None:
            self._glide_anim.stop()
            self._glide_anim = None

        app = QApplication.instance()
        animate = (
            self.isVisible()
            and prev_spot is not None
            and app is not None
            and app.platformName() != "offscreen"
        )
        if animate:
            start_spot = QRectF(prev_spot)
            start_pos = QPoint(prev_pos)
            anim = QVariantAnimation(self)
            anim.setDuration(220)
            anim.setStartValue(0.0)
            anim.setEndValue(1.0)
            anim.setEasingCurve(QEasingCurve.Type.OutCubic)

            def on_step(t):
                lerp_rect = QRectF(
                    start_spot.left() + (target_spot.left() - start_spot.left()) * t,
                    start_spot.top() + (target_spot.top() - start_spot.top()) * t,
                    start_spot.width() + (target_spot.width() - start_spot.width()) * t,
                    start_spot.height() + (target_spot.height() - start_spot.height()) * t,
                )
                px = round(start_pos.x() + (target_pos.x() - start_pos.x()) * t)
                py = round(start_pos.y() + (target_pos.y() - start_pos.y()) * t)
                self._display_spot = lerp_rect
                self.card.move(px, py)
                self._arrow_tip = self._compute_arrow_tip(px, py, cw, ch, lerp_rect)
                self.update()

            anim.valueChanged.connect(on_step)
            self._glide_anim = anim
            anim.start()
        else:
            self._display_spot = target_spot
            self.card.move(target_pos)
            self._arrow_tip = self._compute_arrow_tip(target_pos.x(), target_pos.y(), cw, ch, target_spot)

    # ----- painting & events -----------------------------------------------------------------------------------
    def paintEvent(self, event):
        painter = QPainter(self)
        painter.setRenderHint(QPainter.RenderHint.Antialiasing, True)

        app = QApplication.instance()
        dark = bool(app.property("cetDarkTheme")) if app is not None else False
        colors = theme_colors(dark)
        accent = QColor(colors["accent"])
        sheet = QColor(colors["sheet"])
        scrim = QColor(4, 8, 18, 192) if dark else QColor(11, 17, 32, 152)

        full = QPainterPath()
        full.addRect(QRectF(self.rect()))

        active_spot = self._display_spot or (
            QRectF(self._spotlight_rect.adjusted(-_SPOT_PAD, -_SPOT_PAD, _SPOT_PAD, _SPOT_PAD))
            if self._spotlight_rect is not None else None
        )
        if active_spot is not None:
            cut = active_spot
            hole = QPainterPath()
            hole.addRoundedRect(cut, 14, 14)
            painter.fillPath(full.subtracted(hole), scrim)

            wave = abs(self._pulse_phase - 25) / 25.0
            halo = QColor(accent)
            halo.setAlpha(int(48 + 44 * wave))
            painter.setPen(QPen(halo, 6.5 + 2.5 * wave))
            painter.setBrush(Qt.BrushStyle.NoBrush)
            painter.drawRoundedRect(cut.adjusted(-1, -1, 1, 1), 15, 15)

            painter.setPen(QPen(accent, 2.5))
            painter.drawRoundedRect(cut, 14, 14)
        else:
            painter.fillPath(full, scrim)

        if self._arrow_side and self._arrow_tip is not None:
            cg = self.card.geometry()
            tip = self._arrow_tip
            half = 12.0
            if self._arrow_side == "left":
                base_x = float(cg.left() + 1)
                poly = QPolygonF([tip, QPointF(base_x, tip.y() - half), QPointF(base_x, tip.y() + half)])
                edge_a, edge_b = QPointF(base_x, tip.y() - half), QPointF(base_x, tip.y() + half)
            elif self._arrow_side == "top":
                base_y = float(cg.top() + 1)
                poly = QPolygonF([tip, QPointF(tip.x() - half, base_y), QPointF(tip.x() + half, base_y)])
                edge_a, edge_b = QPointF(tip.x() - half, base_y), QPointF(tip.x() + half, base_y)
            else:
                base_y = float(cg.bottom() - 1)
                poly = QPolygonF([tip, QPointF(tip.x() - half, base_y), QPointF(tip.x() + half, base_y)])
                edge_a, edge_b = QPointF(tip.x() - half, base_y), QPointF(tip.x() + half, base_y)

            painter.setPen(Qt.PenStyle.NoPen)
            painter.setBrush(sheet)
            painter.drawPolygon(poly)
            painter.setPen(QPen(accent, 2.2, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin))
            painter.drawLine(edge_a, tip)
            painter.drawLine(tip, edge_b)

    def showEvent(self, event):
        super().showEvent(event)
        self._refresh_spotlight()
        app = QApplication.instance()
        if app is not None and app.platformName() != "offscreen":
            self._pulse_timer.start()

    def hideEvent(self, event):
        self._pulse_timer.stop()
        if self._glide_anim is not None:
            self._glide_anim.stop()
        super().hideEvent(event)

    def keyPressEvent(self, event):
        if event.key() == Qt.Key.Key_Escape:
            self.reject()
            return
        if event.key() == Qt.Key.Key_Right:
            self.advance()
            return
        if event.key() == Qt.Key.Key_Left:
            self.show_step(self.pages.currentIndex() - 1)
            return
        super().keyPressEvent(event)

    # ----- behaviour -------------------------------------------------------------------------------------------
    def _refresh_spotlight(self):
        idx = self.pages.currentIndex()
        step = self._step_defs[idx]
        self._spotlight_rect = step["target"]()
        self._layout_card_and_arrow(step["placement"])
        self.update()

    def go_page(self, section, settings_tab=None):
        if self.pages.currentIndex() == 0:
            self.apply_exam()
        mark_guide_seen(self.window)

        def work():
            self.window.go(section)
            if section == "settings" and settings_tab is not None:
                self.window.preferences.tabs.setCurrentIndex(settings_tab)

        self.next_action = work
        self.accept()

    def open_sync_dialog(self, kind):
        if self.pages.currentIndex() == 0:
            self.apply_exam()
        mark_guide_seen(self.window)

        def work():
            self.window.go("settings")
            self.window.preferences.tabs.setCurrentIndex(2)
            if kind == "lan":
                self.window.show_lan()
            elif kind == "cloud":
                self.window.show_cloud_sync()

        self.next_action = work
        self.accept()

    def refresh_bank_status(self):
        api = self.window.api
        if api.client is not None and api.public_ready:
            self.bank_status.setText("✓ 题库已就绪，可以直接开始练习。")
            ready = True
        elif self.window.job:
            self.bank_status.setText("题库正在下载，可以继续浏览指引，进度显示在「真题文库」页面。")
            ready = True
        else:
            mib = self.window.content.bank_download_bytes() / (1024 * 1024)
            size = f"（约 {mib:.0f} MiB）" if mib >= 1 else ""
            self.bank_status.setText(f"现在下载{size}或稍后在「真题文库」页面点「下载题库」都可以。")
            ready = False
        self.download.setEnabled(not ready)
        self.archive.setEnabled(not self.window.job)

    def start_download(self):
        if not self.window.job and not self.window.api.public_ready:
            self.window.prepare()
        self.refresh_bank_status()

    def apply_exam(self):
        exam = self.exam_choice.currentData()
        if exam and exam != self.window.exam:
            self.window.selector.setCurrentIndex(self.window.selector.findData(exam))

    def show_step(self, index):
        count = len(self._step_defs)
        index = min(max(0, index), count - 1)
        if self.pages.currentIndex() == 0 and index != 0:
            self.apply_exam()
        self.pages.setCurrentIndex(index)
        step = self._step_defs[index]
        self.title_label.setText(step["title"])
        self.body_label.setText(step["body"])
        self.kicker.setText(f"第 {index + 1} / {count} 步")
        self.progress.setValue(index + 1)
        self.back.setEnabled(index > 0)
        last = index == count - 1
        self.forward.setText("开始学习" if last else "下一步 →")
        self.skip.setVisible(not last)
        for position, dot in enumerate(self.dot_labels):
            dot.setObjectName("Kicker" if position == index else "Muted")
            dot.style().unpolish(dot)
            dot.style().polish(dot)
        if index == 2:
            self.refresh_bank_status()
        self._refresh_spotlight()

    def advance(self):
        index = self.pages.currentIndex()
        if index + 1 < len(self._step_defs):
            self.show_step(index + 1)
        else:
            self.accept()

    def done(self, result):
        if self.pages.currentIndex() == 0:
            self.apply_exam()
        mark_guide_seen(self.window)
        super().done(result)
