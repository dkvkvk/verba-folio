"""Offline round, import-safety and logical-pixel layout regressions. Run per QT_SCALE_FACTOR."""
import os
from pathlib import Path
import random
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
from PySide6.QtCore import QTimer, Qt, QtMsgType, qInstallMessageHandler
from PySide6.QtWidgets import QCheckBox, QComboBox, QDialog, QPushButton

from archive_health import confirm_import, overview, preview_import
from cloud_sync import (build_sync_payload, encrypt_payload, loaded_web_records, merge_web_records,
                        read_local_backup, web_records_path)
from desktop_main import ImportDialog, Window, create_application
from exam_room import ExamRoom, show_report
from exam_tools import BookletDialog, FrequencyDialog
from reading_widgets import CauseEditor
from round_dialog import RoundDialog
from runtime import write_json
from smart_round import RoundPlan, choose_cards, latest_draft, select_retries
from study_plans import study_continuation
from ui import THEME_PRESETS, theme_colors

KEY = "cet4-2025-12-1"
UID = KEY + ":reading1:47"


def example_record():
    return dict(uid=KEY + ":writing:1", paper_key=KEY, draft="First draft.", ai_feedback="", type="writing",
                customPrompt="Write a proposal for a library.", rubric_checks=[], updated_at=10)


def contrast(a, b):
    def luminance(color):
        rgb = [int(color[i:i + 2], 16) / 255 for i in (1, 3, 5)]
        return sum((v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4) * w
                   for v, w in zip(rgb, (.2126, .7152, .0722)))
    lo, hi = sorted(map(luminance, (a, b)))
    return (hi + .05) / (lo + .05)


class RoundTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = create_application()

    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name)
        self.window = Window(self.path)
        self.window.setAttribute(Qt.WidgetAttribute.WA_DontShowOnScreen)
        self.window.resize(1024, 700)
        self.window.show()
        self.app.processEvents()

    def tearDown(self):
        self.window.close()
        self.app.processEvents()
        self.assertFalse(any(t.isActive() for t in self.window.findChildren(QTimer)))
        self.window.deleteLater()

    def click(self, widget, text):
        buttons = [b for b in widget.findChildren(QPushButton) if b.isVisibleTo(widget) and b.text() == text]
        self.assertEqual(len(buttons), 1, text)
        self.assertTrue(buttons[0].isEnabled(), text)
        buttons[0].click()
        self.app.processEvents()

    def test_continue_draft_opens_original_without_rewriting_or_duplicating(self):
        w = self.window
        w.exam = "cet4"
        original = example_record()
        records = merge_web_records({}, dict(compositions=[original]))
        write_json(web_records_path(w), records)
        w.go("today")
        self.assertEqual(w.today.resume_button.text(), "继续写译")
        self.assertIsNone(study_continuation(records, "cet6"))
        w.today.resume_button.click()
        self.assertEqual(w.studio.editor.toPlainText(), original["draft"])
        self.assertEqual(loaded_web_records(w)["compositions"], records["compositions"])
        w.studio.editor.setPlainText("Second draft.")
        w.go("today")
        w.today.resume_button.click()
        self.assertEqual(w.studio.editor.toPlainText(), "Second draft.")
        w.studio.save(completed_at=123)
        w.go("today")
        self.assertTrue(w.today.resume_strip.isHidden())
        self.assertEqual(len(loaded_web_records(w)["compositions"]), 1)

    def test_continue_original_session_filters_exam_submission_and_mock(self):
        w = self.window
        w.exam = "cet4"
        w.api.start(allow_empty=True)
        from app import db
        conn = db.connect()
        try:
            with conn:
                pid = conn.execute("INSERT INTO papers(paper_key,exam_type,year,month,set_no,audio_path) "
                                   "VALUES(?,'cet4',2025,12,1,'fixture.mp3')", (KEY,)).lastrowid
                for section, number in (("reading1", 47), ("listening", 5)):
                    conn.execute("INSERT INTO questions(uid,paper_id,paper_key,section,q_no,q_index,qtype) "
                                 "VALUES(?,?,?,?,?,0,'mcq')", (f"{KEY}:{section}:{number}", pid, KEY, section, number))
                sid = conn.execute("INSERT INTO sessions(paper_id,mode,current_uid) VALUES(?,'full',?)",
                                   (pid, UID)).lastrowid
                conn.execute("INSERT INTO sessions(paper_id,mode,current_uid) VALUES(?,'mock',?)", (pid, UID))
            params = dict(exam="cet4", include_practice=True)
            def read():
                return w.api.request("stats/unfinished-listening", params=params)["practice"]
            self.assertEqual(read()["id"], sid)
            w.go("today")
            self.assertIn("第 47 题", w.today.resume_text.text())
            with patch.object(w, "practice") as launch:
                w.today.resume_button.click()
                launch.assert_called_once_with(sid)
            with conn:
                conn.execute("UPDATE sessions SET current_uid=?,audio_pos=94.8,audio_paper_key=? WHERE id=?",
                             (KEY + ":listening:5", KEY, sid))
            target = study_continuation(dict(compositions=[]), w.exam, read())
            self.assertEqual(target[0], "继续听力")
            self.assertIn("01:34", target[1])
            params["exam"] = "cet6"
            self.assertIsNone(read())
            params["exam"] = "cet4"
            with conn:
                conn.execute("UPDATE sessions SET submitted_at='2026-01-01' WHERE id=?", (sid,))
            self.assertIsNone(read())
        finally:
            conn.close()

    def test_order_duration_and_polysemy(self):
        rows = {str(n): dict(term=str(n), due=n) for n in range(22, 0, -1)}
        for minutes in (10, 15, 20):
            cards = choose_cards(rows, "cet6", minutes, now=100)
            self.assertEqual([c["due"] for c in cards], list(range(1, minutes - 4)))
            other = choose_cards({"address": dict(due=10)}, "cet6", minutes, now=0, rng=random.Random(2))
            self.assertEqual(len({c["term"] for c in other}), minutes - 5)
            self.assertTrue(all("example" in c and c["term"] != "address" for c in other))
        rows = [dict(uid=str(i), last_review=i, mistake_tags=["syntax"] if i >= 2 else [], resolved=i == 3)
                for i in range(7)]
        selected, tag = select_retries(rows, 3, lambda uid: None if uid == "2" else dict(uid=uid, answer="A", choices=[("A", "x")]))
        self.assertEqual([r["uid"] for r in selected], ["4", "5", "6"])
        self.assertEqual(tag, "长难句误解")
        selected, tag = select_retries(rows[:2], 1, lambda uid: dict(uid=uid, answer="A", choices=[("A", "x")]))
        self.assertEqual((selected[0]["uid"], tag), ("0", ""))
        draft = example_record()
        self.assertEqual(latest_draft(dict(compositions=[draft, dict(draft, updated_at=12, selfScore=0),
                                                        dict(draft, updated_at=11, completed_at=11)]))["record"], draft)

    def test_round_persists_only_real_answers_and_updates_today(self):
        window = self.window
        records = merge_web_records({}, dict(compositions=[example_record()]))
        write_json(web_records_path(window), records)
        window.go("studio")
        self.assertFalse(window.studio.other_drafts.isHidden())
        window.studio.exam.setCurrentText("四级")
        window.studio.start(next(task for task in window.studio.filtered if task["uid"] == example_record()["uid"]))
        self.assertEqual(window.studio.editor.toPlainText(), "First draft.")
        window.go("today")
        records = loaded_web_records(window)
        card = next(iter(window.book.items.values()))
        row = dict(uid=UID, q_no=47, paper_key=KEY, stem="Why?", answer="A", choices=[("A", "A reason"), ("B", "Other")])
        plan = RoundPlan(15, [card], [row], "定位偏差", latest_draft(records))
        with patch("round_dialog.plan_round", return_value=plan):
            dialog = RoundDialog(window, 15)
        dialog.setAttribute(Qt.WidgetAttribute.WA_DontShowOnScreen)
        dialog.show()
        self.app.processEvents()
        for name in ("翻看释义", "记得", "继续下一项"):
            self.click(dialog, name)
        self.assertGreater(window.book.items[card["term"].casefold()]["due"], 0)
        dialog.choice_group.buttons()[0].click()
        self.click(dialog, "提交答案")
        self.click(dialog, "继续下一项")
        dialog.draft.setPlainText("Updated.")
        self.assertTrue(dialog.autosave.isActive())
        self.click(dialog, "完成练习")
        self.assertFalse(dialog.autosave.isActive())
        self.assertIn("温故 1 词 · 客观题正确率 100%（1/1）", window.prefs["today_round"]["summary"])
        records = loaded_web_records(window)
        self.assertTrue(records["mastery"][0]["resolved"])
        self.assertEqual(records["compositions"][0]["draft"], "Updated.")
        self.assertIn("completed_at", records["compositions"][0])
        self.click(dialog, "返回今日日课")
        window.today.refresh()
        self.assertTrue(window.today.round_summary.isVisible())
        self.assertEqual(window.current, "today")
        window.go("studio")
        self.assertEqual(window.studio.editor.toPlainText(), "Updated.")
        self.assertEqual(loaded_web_records(window), records)

    def test_narrow_first_use_has_actions_and_pinned_settings(self):
        w = self.window
        self.assertEqual(w.today.actions[1].text(), "下载题库")
        self.assertIn("无需复习", w.today.steps[1][0].accessibleName())
        w.go("review")
        for width, height in ((850, 590), (1024, 700)):
            w.resize(width, height)
            self.app.processEvents()
            self.assertEqual(w.viewport.horizontalScrollBar().maximum(), 0)
            self.assertEqual(w.nav_scroll.horizontalScrollBar().maximum(), 0)
            for control in (w.account_entry, w.navigation["settings"]):
                self.assertTrue(control.isVisibleTo(w))
                self.assertTrue(w.rect().contains(control.mapTo(w, control.rect().bottomRight())))
            self.assertTrue(w.review.filters[0].isHidden())
            self.assertFalse(w.review.blanks[0][3].isHidden())
        with patch.object(w, "prepare") as prepare:
            self.click(w.review, "下载题库")
            self.assertEqual(w.current, "papers")
            prepare.assert_called_once()

    def test_no_bank_skips_unavailable_items_and_does_not_invent_accuracy(self):
        self.window.book.items = {}
        with patch("smart_round.blocks", return_value=()):
            dialog = RoundDialog(self.window, 10)
        dialog.setAttribute(Qt.WidgetAttribute.WA_DontShowOnScreen)
        dialog.show()
        self.click(dialog, "完成阅读")
        self.assertIn("客观题正确率 —", self.window.prefs["today_round"]["summary"])
        dialog.accept()

    def test_validated_plain_and_encrypted_preview_cancel_staleness_and_confirmation(self):
        window = self.window
        window.book.items = {}
        initial = build_sync_payload(window)
        records = dict(compositions=[example_record()], attempts=[dict(uid=UID, chosen="B", is_correct=0, submitted_at=8)],
                       mistakeTags={UID: dict(uid=UID, updated_at=11, deleted=False, tags=["location"], note="")},
                       videoLinks=[dict(key="q:"+UID, deleted=True, updated_at=4)])
        payload = {**initial, "snapshot": dict(initial["snapshot"], vocabulary=[dict(term="address", meaning="处理", updated_at=30)]),
                   "web_records": records}
        file = self.path / "round.json"
        for password in ("", "sample-only"):
            write_json(file, encrypt_payload(payload, password) if password else payload)
            if password:
                with self.assertRaises(ValueError):
                    preview_import(window, file, "bad")
            plan = preview_import(window, file, password)
            self.assertEqual([plan.changes[k]["added"] for k in ("vocabulary", "wrong", "compositions", "mistakeTags", "videoLinks")],
                             [1, 1, 1, 1, 0])
            with patch("desktop_main.QFileDialog.getOpenFileName", return_value=(str(file), "")), \
                 patch("desktop_main.QInputDialog.getText", return_value=(password, True)), \
                 patch.object(ImportDialog, "exec", return_value=QDialog.DialogCode.Rejected):
                window.preferences.import_backup()
            self.assertFalse(window.book.path.exists())
            self.assertFalse(web_records_path(window).exists())
        window.book.edit("other", "其他")
        with self.assertRaisesRegex(ValueError, "预览后"):
            confirm_import(window, plan)
        plan = preview_import(window, file, password)
        write_json(file, {})
        with self.assertRaises(ValueError):
            read_local_backup(file)
        confirm_import(window, plan)
        local = build_sync_payload(window)
        stats = overview(local)
        self.assertEqual([stats[k] for k in ("vocabulary", "compositions", "mistakeTags", "wrong", "videoLinks")], [2, 1, 1, 1, 0])
        self.assertGreater(stats["bytes"], 100)
        write_json(file, payload)
        no_change = preview_import(window, file)
        self.assertTrue(all(r["added"] + r["updated"] == 0 for r in no_change.changes.values()))
        records["mastery"] = [dict(uid=UID, resolved=True, updated_at=15)]
        records["mistakeTags"][UID].update(tags=[], updated_at=15, deleted=True)
        write_json(file, payload)
        changed = preview_import(window, file)
        self.assertEqual(changed.changes["wrong"]["updated"], 1)
        self.assertEqual(changed.changes["mistakeTags"]["deleted"], 1)
        confirm_import(window, changed)
        self.assertEqual(overview(build_sync_payload(window))["wrong"], 0)

    def test_preview_of_notes_only_and_same_paper_legacy_bookmarks(self):
        target = self.path / "notes.json"
        payload = build_sync_payload(self.window)
        payload["web_records"] = dict(notes=[dict(uid=UID, note="Remember", updated_at=7)],
                                     bookmarks=[dict(paper_key=KEY, q_no=i, updated_at=7) for i in (1, 2)])
        write_json(target, payload)
        plan = preview_import(self.window, target)
        self.assertEqual(plan.changes["notes"], {"added": 1, "updated": 0})
        self.assertEqual(plan.changes["bookmarks"], {"added": 2, "updated": 0})
        confirm_import(self.window, plan)
        self.assertTrue(all(not (row["added"] or row["updated"])
                            for row in preview_import(self.window, target).changes.values()))

    def test_palette_contrast(self):
        for theme in THEME_PRESETS:
            for dark in (False, True):
                colors = theme_colors(dark, theme)
                pairs = [(fg, bg) for fg in ("ink", "mute", "accent") for bg in ("sheet", "bg", "faint", "selected")]
                for fg, bg in pairs + [("on", "accent"), ("mark_ink", "mark_bg")]:
                    self.assertGreaterEqual(contrast(colors[fg], colors[bg]), 4.5, (theme, dark, fg, bg))

    def check_controls(self, view):
        self.app.processEvents()
        self.assertLessEqual(view.width(), 1024)
        self.assertLessEqual(view.height(), 700)
        for control in view.findChildren(QPushButton) + view.findChildren(QCheckBox):
            if control.isVisibleTo(view) and control.text() and not control.isWindow():
                text = control.text().replace("&", "")
                needed = control.fontMetrics().horizontalAdvance(text)
                self.assertGreaterEqual(control.width(), needed + 8, (view.windowTitle(), text, control.sizeHint()))
        self.assertFalse(view.grab().isNull())

    def test_word_controls_fit_and_management_is_separate(self):
        window = self.window
        window.go("words")
        page = window.words
        self.assertFalse(page.transfer.isVisible())
        self.assertTrue(page.book_tools.isVisible())
        for mode in ("flash", "dictation", "spelling"):
            page.study_mode.setCurrentIndex(page.study_mode.findData(mode))
            self.check_controls(window)
            self.assertEqual(window.viewport.horizontalScrollBar().maximum(), 0, mode)

        def save_settings(dialog):
            dialog.setAttribute(Qt.WidgetAttribute.WA_DontShowOnScreen)
            dialog.show()
            self.check_controls(dialog)
            accent = next(c for c in dialog.findChildren(QComboBox) if c.accessibleName() == "发音口音")
            accent.setCurrentIndex(accent.findData("uk"))
            dialog.accept()
            return dialog.result()

        with patch.object(QDialog, "exec", save_settings):
            page.edit_settings()
        self.assertEqual(page.study.setting("accent"), "uk")
        page.book_toggle.click()
        self.assertTrue(page.transfer.isVisible())
        page.set_zen(True)
        self.assertTrue(page.book_toggle.isVisible())
        page.book_toggle.click()
        self.assertFalse(page.transfer.isVisible())
        self.assertFalse(page.practice_controls.isVisible())
        self.assertFalse(page.book_tools.isVisible())
        self.assertFalse(page.book_toggle.isVisible())
        page.set_zen(False)
        self.assertTrue(page.practice_controls.isVisible())

    def test_narrow_dialogs_and_timer_lifetimes(self):
        window = self.window
        messages = []
        def listen(kind, context, text):
            if kind in (QtMsgType.QtWarningMsg, QtMsgType.QtCriticalMsg, QtMsgType.QtFatalMsg):
                messages.append(text)
        prior = qInstallMessageHandler(listen)
        try:
            print("Window scale", window.devicePixelRatioF())
            for name in ("today", "studio", "settings", "review", "today"):
                window.go(name)
                if name == "review":
                    hint = window.review.summary[0]
                    self.app.processEvents()
                    self.assertGreaterEqual(hint.width(), hint.fontMetrics().horizontalAdvance(hint.text()))
                    if not window.review.rows:
                        self.assertFalse(any(action.isVisible() for action in window.review.board_actions[0]))
                elif name == "studio":
                    from writing_studio import prompt_excerpt
                    self.assertEqual(prompt_excerpt("A good introduction", 10), "A good…")
                    self.assertEqual(prompt_excerpt("这是翻译原文", 4), "这是翻译…")
                    window.studio.start(window.studio.filtered[0])
                    window.studio.editor.setPlainText("Stay focused.")
                    window.studio.toggle_assistant_pane()
                    self.check_controls(window)
                    window.studio.toggle_assistant_pane()
                    self.assertTrue(window.studio.prompt_pane.isVisible())
                    window.studio.toggle()
                elif name == "settings":
                    window.preferences.tabs.setCurrentIndex(2)
                    self.assertIn("估算体积", window.preferences.archive_summary.text())
                self.check_controls(window)
                self.assertEqual(window.today.rollover.isActive(), name == "today")
            self.assertFalse(window.studio.clock.isActive())
            path = self.path / "local.json"
            write_json(path, build_sync_payload(window))
            plan = preview_import(window, path)
            exam = dict(paper=dict(paper_key=KEY), questions=[dict(uid=KEY+":writing:1", section="writing",
                        q_no=1, section_cn="作文", stem="Write a proposal.")], sections={})
            for control in (FrequencyDialog(window.words), BookletDialog(window), CauseEditor(window, window, UID),
                            ImportDialog(window, path.name, plan), ExamRoom(window, exam, self.path/"checkpoint.json")):
                control.setAttribute(Qt.WidgetAttribute.WA_DontShowOnScreen)
                control.ensurePolished()
                control.layout().activate()
                control.show()
                self.check_controls(control)
                with patch("exam_room.choose", return_value=True):
                    control.reject()
                self.app.processEvents()
                self.assertFalse(any(t.isActive() for t in control.findChildren(QTimer)))
                control.deleteLater()
            def inspect_dialog(dialog):
                dialog.setAttribute(Qt.WidgetAttribute.WA_DontShowOnScreen)
                dialog.ensurePolished()
                dialog.layout().activate()
                dialog.show()
                self.check_controls(dialog)
                dialog.accept()
            with patch.object(QDialog, "exec", inspect_dialog):
                show_report(window, dict(paper_key=KEY, exam="cet4", objective=230, updated_at=99, answers={}), rows=[])
                window.studio.review()
            window.close()
            self.app.processEvents()
        finally:
            qInstallMessageHandler(prior)
        self.assertEqual(messages, [])


if __name__ == "__main__":
    unittest.main(verbosity=2)
