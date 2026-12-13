"""Offline v1 protocol and native UI checks, using a fresh profile and fixture-only BV codes."""
import json
import os
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch
from urllib.parse import unquote

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
from PySide6.QtGui import QImage
from PySide6.QtWidgets import QPushButton

from check_extensions import fixture
from cloud_sync import (build_sync_payload, decrypt_payload, export_local_backup, loaded_web_records,
                        merge_web_records, normalize_web_records, read_local_backup)
from desktop_main import Window, create_application
from esq import ESQPackage
from mock_exam import MockReport
from practice import Practice, QuestionDetail
from video_dialog import VideoDialog
from video_guides import load_index, merge_links, parse_video, resolve, scopes, search_url, video_url

BASE = Path(__file__).resolve().parents[1]
TESTS = BASE / "android_native/app/src/test/resources"
BV = "BV0000000009"
ITEM = {"paper_key": "test-paper", "uid": "test-paper:reading1:1", "q_no": 1, "section": "reading1"}


def data(path):
    return json.loads(path.read_text(encoding="utf-8"))


def guides(widget):
    return [b for b in widget.findChildren(QPushButton) if b.text() == "B 站视频讲解"]


class VideoTests(unittest.TestCase):
    def test_parser(self):
        self.assertEqual(parse_video(BV), {"bvid": BV, "p": 1, "t": 0})
        source = "https://m.bilibili.com/video/" + BV + "/?p=3&t=1h2m3s&from=test#extra"
        clip = parse_video(source)
        self.assertEqual(clip, {"bvid": BV, "p": 3, "t": 3723})
        self.assertEqual(parse_video(video_url(clip)), clip)
        with self.assertRaisesRegex(ValueError, "完整链接"):
            parse_video("https://b23.tv/demo")
        url = "https://www.bilibili.com/video/" + BV
        for bad in [BV.lower(), BV + "9", "javascript:alert(1)", "file:///test", url.replace("https", "http"),
                    url.replace(".com", ".com.evil.test"), url.replace(".com", ".com:443"), url.replace("www", "u@www"),
                    url.replace("video", "x/../video"), url + "/x", *(url + "?" + s for s in
                    ("t=-1", "t=1.5", "t=1s2m", "t=86401", "t=", "t=1&t=1", "p=0", "p=1001", "p=-1", "p=2&p=3"))]:
            with self.assertRaises(ValueError, msg=bad):
                parse_video(bad)

    def test_priority_and_catalog(self):
        index = data(TESTS / "video-guides-fixture.json")
        records = [dict(key=k, updated_at=10, deleted=False, bvid=BV, p=i + 1) for i, (k, _) in enumerate(scopes(ITEM))]
        for i, item in enumerate((ITEM, dict(ITEM, uid="q"), {"paper_key": "test-paper"})):
            self.assertEqual(resolve(ITEM, records[i:], index)[2]["p"], i + 1)
            self.assertEqual(resolve(item, [], index)[2]["bvid"], f"BV000000000{3-i}")
        self.assertEqual(load_index()["version"], 1)
        keys = {r["paper_key"] for r in data(BASE / "web/writing-tasks.json")}
        self.assertGreaterEqual(len(keys), 168)
        for paper in keys:
            url = search_url(dict(ITEM, paper_key=paper))
            self.assertTrue(url.startswith("https://search.bilibili.com/all?keyword="))
            self.assertIn("第1题 真题讲解", unquote(url))

    def test_ties_old_backup_and_cloud(self):
        key = "q:" + ITEM["uid"]
        base = dict(key=key, bvid=BV, deleted=False, updated_at=10)
        low, high = dict(base, title="😀"), dict(base, title="\ue000")
        tomb = dict(key=key, deleted=True, updated_at=10)
        for first, second in ((low, high), (high, low)):
            self.assertEqual(merge_links([first, second])[0]["title"], high["title"])
            self.assertEqual(merge_links([first, tomb, second]), [tomb])
        self.assertNotIn("url", merge_links([dict(base, url="discard")])[0])
        self.assertEqual(merge_web_records({"videoLinks": [base]}, {})["videoLinks"][0]["bvid"], BV)
        with self.assertRaises(ValueError):
            normalize_web_records({"videoLinks": [dict(base, p=0)]}, strict=True)
        for name in ("sync-vector", "video-sync-vector"):
            vector = data(TESTS / (name + ".json"))
            wire = decrypt_payload(vector["envelope"], vector["passphrase"])
            self.assertEqual(wire, vector["payload"])
            if name == "video-sync-vector":
                self.assertEqual(merge_web_records({}, wire["web_records"]), wire["web_records"])

    def test_native_submission_mock_and_binding_roundtrip(self):
        app = create_application()
        with tempfile.TemporaryDirectory(prefix="verba-video-check-") as path:
            root = Path(path)
            win = Window(root / "profile")
            self.addCleanup(win.close)
            image = QImage(8, 8, QImage.Format.Format_RGB32)
            image.fill(0)
            image.save(str(root / "tiny.png"))
            package = root / "study.esq"
            fixture(package, (root / "tiny.png").read_bytes(), "1.0", False)
            self.assertEqual(win.api.import_esq(ESQPackage.read(package), threading.Event()), (1, 0))
            win.finish_esq((1, 0))
            paper = win.papers.rows[0]
            key = paper["paper_key"]
            sid = win.api.request("sessions", "POST", params={"paper_key": key})["session_id"]
            with patch("video_dialog.load_index", side_effect=AssertionError("prefetched index")):
                desk = Practice(win, sid)
                desk.show()
                app.processEvents()
                self.assertFalse(guides(desk))
                self.assertTrue(desk.structure.isHidden())
                desk.group.buttons()[0].click()
                self.assertFalse(guides(desk))
                desk.submit_now()
                app.processEvents()
                self.assertTrue(desk.reviewing and guides(desk))
                if desk.current["section"] not in {"listening", "writing", "translation"}:
                    self.assertFalse(desk.structure.isHidden())
                    before = desk.material.toPlainText()
                    desk.structure.click()
                    self.assertEqual(before, desk.material.toPlainText())
            uid = desk.current["uid"]
            item = win.api.request(f"questions/{uid}", params={"session": sid})
            detail = QuestionDetail(desk, win.api, item, video_window=win)
            self.assertTrue(guides(detail))
            dialog = VideoDialog(detail, win, item)
            for i in range(3):
                dialog.scope.setCurrentIndex(i)
                dialog.input.setText(BV)
                dialog.save()
            self.assertEqual(len(loaded_web_records(win)["videoLinks"]), 3)
            dialog.scope.setCurrentIndex(0)
            dialog.input.setText("https://www.bilibili.com/video/" + BV + "/?p=2&t=1m5s")
            dialog.save()
            self.assertEqual(dialog.hit[2]["t"], 65)
            for password in ("", "测试口令"):
                file = root / "test.json"
                export_local_backup(win, file, password)
                restored = read_local_backup(file, password)
                self.assertEqual(restored["web_records"]["videoLinks"], loaded_web_records(win)["videoLinks"])
            dialog.save(True)
            self.assertTrue(dialog.hit[0].startswith("s:"))
            cloud = build_sync_payload(win, existing_remote=restored)
            self.assertTrue(next(r for r in cloud["web_records"]["videoLinks"] if r["key"] == "q:" + uid)["deleted"])
            win.go("review")
            win.review.source = [{**item, "wrong": True}, {**item, "paper_key": "other", "uid": "other:reading1:1", "wrong": True}]
            win.review.bound_only.setChecked(True)
            self.assertEqual([r["uid"] for r in win.review.rows], [uid])
            dialog.close()
            detail.close()
            desk.close()

            limits = {q["section"]: 60 for q in win.api.request(f"papers/{key}")["questions"]}
            mock_id = win.api.request("sessions/mock", "POST", data={"paper_key": key, "limits": limits})["session_id"]
            mock = Practice(win, mock_id)
            mock.show()
            app.processEvents()
            self.assertFalse(guides(mock))
            self.assertTrue(mock.structure.isHidden())
            mock.group.buttons()[0].click()
            self.assertFalse(guides(mock))
            mock.submit_now()
            self.assertTrue(guides(mock))
            recap = MockReport(mock, win.content.profile, mock.session, mock.questions)
            self.assertTrue(guides(recap))
            recap.close()
            mock.close()
            win.close()
            app.processEvents()


if __name__ == "__main__":
    unittest.main(verbosity=2)
