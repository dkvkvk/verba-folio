"""v4.1 native reading, quiz and cross-platform tag regression tests."""
import json
import os
import sys
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
from PySide6.QtCore import Qt
from PySide6.QtTest import QTest
from PySide6.QtWidgets import QDialog, QPushButton

from cloud_sync import (build_sync_payload, decrypt_payload, export_local_backup, loaded_web_records,
                        merge_web_records, normalize_web_records, read_local_backup)
from desktop_main import Window, create_application
from esq import JsonPaperPackage
from exam_kit import booklet, format_booklet
from practice import Practice
from reading_core import (article, article_export, block_matches, blocks, cause_stats,
                          merge_causes, reading_time)
from reading_widgets import ArticleReader, CauseEditor, ImportArticle, text_cursor
from runtime import write_json
from sprint import activity_days, select_drill, weekly_markdown, wrong_rows
from study_tools import normalize_paper


FIXTURES = Path(__file__).resolve().parents[1] / "scripts" / "fixtures"


def fixture(name):
    return json.loads((FIXTURES / (name + ".json")).read_text(encoding="utf-8"))


def buttons(widget, text):
    return [b for b in widget.findChildren(QPushButton) if b.text() == text]


class ReaderTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = create_application()

    def window(self):
        temp = tempfile.TemporaryDirectory(prefix="qt-reader-")
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        win = Window(self.root / "profile")
        # The in-process backend resolves DB_PATH once on import. Keep every test
        # on its own temporary profile even when another test already loaded it.
        if "app.db" in sys.modules:
            database = patch.object(sys.modules["app.db"], "DB_PATH", win.content.database)
            database.start()
            self.addCleanup(database.stop)
        self.addCleanup(win.close)
        return win

    def test_asset_matching_and_utf16(self):
        self.assertGreaterEqual(len(blocks()), 400)
        self.assertEqual(len(blocks()), len({r["key"] for r in blocks()}))
        text = "🙂 ADDRESS readdress address2 address_X. Account for; attribute the change to growth."
        hits = [(a, b, r["expr"]) for a, b, r in block_matches(text)]
        self.assertEqual(hits[0], (3, 10, "address"))
        self.assertFalse(list(block_matches("co-address address_1 a1-address address-like address’s")))
        self.assertFalse(list(block_matches("address", "unknown")))
        self.assertNotIn("account for", [r["expr"] for _, _, r in block_matches("account\nfor")])
        self.assertEqual([name for a, b, name in hits].count("address"), 1)
        self.assertIn("account for", [r for _, _, r in hits])
        self.assertNotIn("account", [r for _, _, r in hits])
        self.assertIn("attribute ... to", [r for _, _, r in hits])
        self.assertNotIn("attribute ... to", [r["expr"] for _, _, r in
                         block_matches("attribute a. To attribute to attribute one two three four five six to")])

    def test_shared_lww_and_crypto(self):
        v = fixture("v41-mistake-tags")
        encrypted = fixture("v41-mistake-tags-encrypted")
        raw = decrypt_payload(encrypted, v["passphrase"])
        self.assertEqual(raw["web_records"]["mistakeTags"], v["remote"])
        old = v["legacy"]["web_records"]
        self.assertNotIn("mistakeTags", merge_web_records(old, {}))
        self.assertNotIn("mistakeTags", merge_web_records(old, {"mistakeTags": {}}))
        local, remote = ({"mistakeTags": v[k]} for k in ("local", "remote"))
        merged = merge_web_records(local, remote)
        self.assertEqual(merged, merge_web_records(remote, local))
        self.assertEqual(merged, merge_web_records(merged, merged))
        self.assertEqual(merged, merge_web_records(old, merged))
        for uid, side in v["winners"].items():
            self.assertEqual(merged["mistakeTags"][uid], {"deleted": False, **v[side][uid]})
        row = dict(uid="q", tags=["listening", "location", "location", "careless", "syntax"],
                   note="  " + "💡" * 121, updated_at=1)
        cleaned = merge_causes({"q": row})["q"]
        self.assertEqual(cleaned["tags"], ["location", "syntax", "careless"])
        self.assertEqual(cleaned["note"], "💡" * 120)
        with self.assertRaises(ValueError):
            normalize_web_records({"mistakeTags": {"q": dict(row, uid="other")}}, strict=True)

    def test_cause_editor_and_file_roundtrip(self):
        win = self.window()
        uid = "cet4-1:reading1:42"
        edit = CauseEditor(win, win, uid)
        self.assertFalse(edit.save_button.isEnabled())
        for key in ("distractor", "location", "syntax"):
            edit.checks[key].click()
        self.assertFalse(edit.checks["careless"].isEnabled())
        edit.note.setText("  看清限定词。 ")
        edit.save_button.click()
        records = loaded_web_records(win)
        row = records["mistakeTags"][uid]
        self.assertEqual(row["note"], "看清限定词。")
        self.assertEqual(row["tags"], ["location", "syntax", "distractor"])
        for key in ("", "test-reader-123"):
            path = self.root / "backup.json"
            export_local_backup(win, path, key)
            imported = read_local_backup(path, key)
            self.assertEqual(imported["web_records"]["mistakeTags"][uid], row)
        edit = CauseEditor(win, win, uid)
        edit.save(True)
        cloud = build_sync_payload(win, existing_remote=imported)
        self.assertTrue(cloud["web_records"]["mistakeTags"][uid]["deleted"])

    def test_stats_drill_and_reports(self):
        ids = ["cet4-1:reading1:" + str(n) for n in (1, 2, 3)]
        records = normalize_web_records(dict(mistakeTags={
            uid: dict(uid=uid, tags=tags, updated_at=10)
            for uid, tags in zip(ids, [["distractor", "syntax"], ["syntax"], ["location"]])}))
        rows = wrong_rows([dict(uid=u, paper_key="cet4-1", wrong_count=n, resolved=n == 3)
                           for n, u in enumerate(ids, 1)], records)
        load = lambda uid: dict(uid=uid, paper_key="cet4-1", q_no=1, answer="A", choices=[("A", "answer")])
        quiz = select_drill(rows, "", [], "仅待攻克错题", 20, load, cause="distractor")
        self.assertEqual([r["uid"] for r in quiz], ids[:1])
        self.assertFalse(select_drill(rows, "", [], "仅待攻克错题", 20, load, cause="location"))
        total, distribution, tips = cause_stats(records, ids[:2])
        self.assertEqual((total, len(tips)), (2, 2))
        self.assertIn("100%", distribution[0])
        self.assertIn("50%", distribution[1])
        self.assertIn("长难句误解", weekly_markdown(activity_days({}, records), tips))
        for answers in (True, False):
            export = booklet(records, quiz, [], [], "cet4", 0, ["wrong"], answers)
            for html in (True, False):
                self.assertEqual("干扰项/偷换概念" in format_booklet(export, html), answers)

    def test_article_validation(self):
        self.assertEqual(reading_time("can't re-enter\n" + "x " * 179), "181 词 · 约 2 分钟")
        for bad in ("", "123", "只有中文", "x" * 40001):
            with self.assertRaises(ValueError):
                article("Sample", bad)
        data = article("Story", "First.\r\n\r\n  Next. ", "译文", "财经")
        self.assertEqual(data["passage"], "First.\n\nNext.")
        self.assertEqual(normalize_paper(article_export(data)), data)
        with self.assertRaises(ValueError):
            article("Text", "Plain words.", category="词" * 65)
        for change in (dict(reading_only=False), dict(questions=[{}]), dict(audio_url="https://example.org/")):
            with self.assertRaises(ValueError):
                normalize_paper(dict(data, **change))

    def test_article_install_reopen_and_tools(self):
        win = self.window()
        form = ImportArticle(win, "cet4")
        form.title.setText("My <b>title</b>")
        form.body.setPlainText("We address this issue.\nAlthough novel, it is useful. <img src=x>")
        form.translation.setPlainText("译文。")
        form.category.setText("科技")
        form.save()
        data = form.data
        package = JsonPaperPackage.from_data(data)
        self.assertEqual(package.article_key, data["paper_key"])
        self.assertEqual(win.api.import_esq(package, threading.Event()), (1, 0))
        win.finish_esq((1, 0))
        self.assertTrue(win.papers.is_article(win.papers.rows[0]))
        with patch("reading_widgets.ArticleReader") as factory:
            opened = factory.return_value.exec
            win.papers.row_actions[0].click()
            opened.assert_called_once()
            win.open_context(dict(uid=data["paper_key"] + ":reader", paper_key=data["paper_key"]))
            self.assertEqual(opened.call_count, 2)
        self.assertEqual(win.api.request("backup/export")["sessions"], [])
        view = ArticleReader(win, data)
        self.addCleanup(view.close)
        view.show()
        self.app.processEvents()
        self.assertEqual(view.editor.toPlainText(), data["passage"])
        cursor = text_cursor(view.editor, 3, 10)
        view.editor.setTextCursor(cursor)
        view.lookup()
        self.assertIn("处理", view.status.text())
        for color in ("yellow", "blue", "green"):
            view.highlight(color)
            self.assertEqual([h["color"] for h in loaded_web_records(win)["highlights"] if not h["deleted"]], [color])
        view.structure.click()
        view.toggle.click()
        self.assertTrue(view.layer.spans)
        self.assertGreater(len(view.editor.extraSelections()), len(view.layer.spans))
        cursor.setPosition(5)
        view.editor.setTextCursor(cursor)
        QTest.mouseClick(view.editor.viewport(), Qt.MouseButton.LeftButton, pos=view.editor.cursorRect(cursor).center())
        self.app.processEvents()
        card = next(q for q in view.findChildren(QDialog) if q.windowTitle() == "熟词僻义")
        buttons(card, "带原句收入生词本")[0].click()
        card.accept()
        item = win.book.items["address"]
        self.assertIn("熟词僻义", item["tags"])
        self.assertEqual(item["contexts"][0]["sentence"], "We address this issue.")
        view.editor.setTextCursor(text_cursor(view.editor, 3, 10))
        view.highlight("")
        self.assertFalse(any(not h["deleted"] for h in loaded_web_records(win)["highlights"]))
        out = self.root / "article.json"
        with patch("reading_widgets.QFileDialog.getSaveFileName", return_value=(str(out), "")):
            view.export()
        self.assertEqual(JsonPaperPackage.read(out).papers, package.papers)

    def test_short_sheet_and_review_filters(self):
        win = self.window()
        win.resize(850, 590)
        win.show()
        path = self.root / "short.json"
        write_json(path, dict(id="short", title="Review", level="cet6", passages=["One passage."],
                              questions=[dict(stem=f"Question {i}?", options=["Yes", "No"], answer="A")
                                         for i in range(1, 6)]))
        win.api.import_esq(JsonPaperPackage.read(path), threading.Event())
        win.finish_esq((1, 0))
        win.go("studio")
        self.assertEqual(win.studio.exam.currentText(), "全部考试")
        win.go("review")
        empty, _, action, local = win.review.blanks[0]
        self.assertFalse(empty.isHidden())
        self.assertTrue(local.isHidden())
        self.assertEqual(action.text(), "去练习")
        action.click()
        self.assertEqual(win.current, "papers")
        sid = win.api.request("sessions", "POST", params={"paper_key": "custom-short"})["session_id"]
        desk = Practice(win, sid)
        self.addCleanup(desk.close)
        desk.resize(1024, 700)
        desk.show()
        self.app.processEvents()
        self.assertTrue(desk.short_strip.isVisible())
        self.assertTrue(desk.right_dock.isHidden())
        desk.short_items[4].click()
        desk.set_answer(desk.current["uid"], "B")
        self.assertEqual(desk.selected, 4)
        self.assertIn("已答", desk.short_items[4].accessibleName())
        desk.sheet_toggle.click()
        self.assertFalse(desk.right_dock.isHidden())
        self.assertEqual(desk.navigation.currentRow(), 4)
        desk.sheet_toggle.click()
        desk.set_desk_mode("mock")
        self.assertFalse(desk.right_dock.isHidden())
        self.assertTrue(desk.short_strip.isHidden())
        desk.set_desk_mode("standard")
        desk.submit_now()
        desk.close()
        win.go("review")
        self.assertTrue(win.review.rows)
        win.review.filter_toggle.click()
        self.app.processEvents()
        self.assertTrue(win.review.advanced.isVisible())
        self.assertEqual(win.viewport.horizontalScrollBar().maximum(), 0)
        search = win.review.boards[0][1]
        search.setText("no such question")
        self.assertFalse(empty.isHidden())
        self.assertEqual(action.text(), "清空筛选")
        action.click()
        self.assertTrue(win.review.rows)
        self.assertEqual(search.text(), "")
        self.assertTrue(empty.isHidden())

    def test_post_submission_gate_and_quiz_modes(self):
        win = self.window()
        path = self.root / "paper.json"
        write_json(path, dict(id="gate", title="Gate", level="cet4", passages=["We account for it."],
                              questions=[dict(stem="One?", options=["Yes", "No"], answer="A")]))
        win.api.import_esq(JsonPaperPackage.read(path), threading.Event())
        win.finish_esq((1, 0))
        sid = win.api.request("sessions", "POST", params={"paper_key": "custom-gate"})["session_id"]
        with patch("reading_widgets.block_matches", side_effect=AssertionError("spoiler")):
            desk = Practice(win, sid)
            self.addCleanup(desk.close)
            desk.show()
            self.app.processEvents()
            self.assertTrue(desk.blocks.isHidden())
            self.assertFalse(buttons(desk, "错因标签"))
            desk.set_answer(desk.current["uid"], "B")
            desk.submit_now()
            self.app.processEvents()
        self.assertFalse(desk.blocks.isHidden())
        self.assertTrue(buttons(desk, "错因标签"))
        desk.blocks.click()
        self.assertIn("account for", [r["expr"] for _, _, r in desk.block_layer.spans])
        desk.close()
        win.go("words")
        with patch.object(win.words, "maybe_speak"):
            for action, mode in zip(win.words.block_menu.actions(), ("quick-flash", "meaning")):
                action.trigger()
                self.assertEqual(win.words.practice_mode, mode)
                self.assertTrue(win.words.quick_rows)
                if mode == "meaning":
                    self.assertEqual(len(win.words.quick_choices), 4)


if __name__ == "__main__":
    unittest.main(verbosity=2)
