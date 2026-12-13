"""Run once per QT_SCALE_FACTOR. Offscreen, synthetic PCM only, no microphone."""
from array import array
from hashlib import sha256
import json
import os
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
from PySide6.QtCore import QTimer, Qt
from PySide6.QtMultimedia import QAudioFormat
from PySide6.QtTest import QTest
from PySide6.QtWidgets import QLineEdit

from cloud_sync import encrypt_payload, merge_web_records, read_local_backup
from desktop_main import Window, create_application
from practice import Audio, structure_ranges
from shadowing import peak_percent
from vocabulary import WordBook

FIXTURE = Path(__file__).resolve().parents[1] / "android_native/app/src/test/resources/polish-load.json"


def canonical(data, fields):
    def show(value):
        if isinstance(value, bool):
            return str(value).lower()
        if isinstance(value, list):
            return ",".join(map(str, value))
        return str(int(value)) if isinstance(value, float) and value.is_integer() else str(value)
    lines = []
    for category, labels in fields.items():
        records = data["snapshot" if category == "vocabulary" else "web_records"][category]
        for row in records:
            lines.append("|".join([category, *(show(row.get(key, "")) for key in labels.split())]))
    return sha256("\n".join(sorted(lines)).encode()).hexdigest()


class Polish(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = create_application()

    def test_shared_large_backup(self):
        data = json.loads(FIXTURE.read_text("utf8"))
        a, b = data["base"], data["delta"]
        with tempfile.TemporaryDirectory() as path:
            book = WordBook(Path(path))

            def merge(*archives):
                book.items.clear()
                records = {}
                for archive in archives:
                    book.merge(archive["snapshot"]["vocabulary"], save=False, synchronize=True)
                    records = merge_web_records(records, archive.get("web_records"))
                return dict(format=a["format"], web_records=records,
                            snapshot={**a["snapshot"], "vocabulary": list(book.items.values())})

            start = time.perf_counter()
            result = merge(a, b)
            print("Qt merge ms:", round(1000 * (time.perf_counter() - start), 1))
            for sample in (result, merge(b, a), merge(result, b, a), merge(result, {"snapshot": a["snapshot"]})):
                self.assertEqual(canonical(sample, data["fields"]), data["sha256"])
            file = Path(path) / "large.json"
            for password in ("", "fixture-only"):
                start = time.perf_counter()
                payload = encrypt_payload(result, password) if password else result
                file.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf8")
                restored = read_local_backup(file, password)
                print("Qt restore incl export ms, encrypted =", bool(password), round(1000 * (time.perf_counter() - start), 1))
                self.assertEqual(canonical(restored, data["fields"]), data["sha256"])

    def test_structure_and_meter(self):
        source = "😀 <script>whoever WHO (aside); provided that —yes— unless"
        encoded = source.encode("utf-16-le")
        self.assertEqual([encoded[a*2:b*2].decode("utf-16-le") for a, b, _ in structure_ranges(source)],
                         ["WHO", "(aside)", ";", "provided that", "—yes—", "unless"])
        self.assertEqual(peak_percent(array("h", [-16384, 0]).tobytes(), QAudioFormat.SampleFormat.Int16), 50)
        self.assertEqual(peak_percent(array("f", [0.0, .75]).tobytes(), QAudioFormat.SampleFormat.Float), 75)

    def test_narrow_window_lazy_views_keys_and_shutdown(self):
        with tempfile.TemporaryDirectory() as path:
            window = Window(Path(path))
            window.resize(800, 520)
            window.show()
            self.app.processEvents()
            self.assertTrue(all(v is None for v in (window.studio, window.study, window.report,
                                                    window.assistant, window._chat_store)))
            self.assertLessEqual(window.width(), 800)
            for name in ("study", "studio", "report", "assistant", "review", "today"):
                window.go(name)
                self.app.processEvents()
                self.assertTrue(window.stack.currentWidget().isVisible())
                self.assertGreater(window.viewport.viewport().width(), 400)
                self.assertFalse(window.grab().isNull())
            print("Qt screen factor:", window.devicePixelRatioF(), "size:", window.size())
            player = Audio(window.content)
            entry = QLineEdit(player)
            player.show()
            self.app.processEvents()
            with patch.object(player, "play") as play, patch.object(player, "set_marker") as marker, \
                    patch.object(player, "replay_segment") as replay, patch.object(player, "seek_by") as seek:
                for key in (Qt.Key.Key_Space, Qt.Key.Key_BracketLeft, Qt.Key.Key_BracketRight, Qt.Key.Key_R,
                            Qt.Key.Key_Comma, Qt.Key.Key_Period):
                    QTest.keyClick(player, key)
                QTest.keyClicks(entry, " []r,.")
                self.assertEqual(entry.text(), " []r,.")
                play.assert_called_once()
                replay.assert_called_once()
                self.assertEqual([m.args[0] for m in marker.call_args_list], [True, False])
                self.assertEqual([m.args[0] for m in seek.call_args_list], [-3000, 3000])
            player.close_media()
            player.close()
            window.close()
            self.app.processEvents()
            self.assertFalse(any(timer.isActive() for timer in window.findChildren(QTimer)))
            window.deleteLater()


if __name__ == "__main__":
    unittest.main(verbosity=2)
