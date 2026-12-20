"""Plugin registry, SHA-256 verification, minimalist toggles, and native Qt widget checks."""
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")

from PySide6.QtCore import Qt
from PySide6.QtWidgets import QApplication, QLabel

import plugins as plugin_mod

REPO_ROOT = Path(__file__).resolve().parent.parent
PLUGINS_DIR = REPO_ROOT / "plugins"


class DummyBook:
    def __init__(self):
        self.items = {}


class DummyStatus:
    def __init__(self):
        self.text = ""

    def setText(self, text):
        self.text = text


class DummyWindow:
    def __init__(self, manager):
        self.plugins = manager
        self.book = DummyBook()
        self.status = DummyStatus()
        self.exam = "cet6"
        self.cloud_closing = False
        self.navigated = []
        self.rebuilt = 0
        self.visibility_applied = 0

    def go(self, section):
        self.navigated.append(section)

    def rebuild_plugin_navigation(self):
        self.rebuilt += 1

    def apply_module_visibility(self):
        self.visibility_applied += 1

    def commit_agent_words(self, entries):
        added = 0
        for row in entries:
            key = row["term"].casefold()
            if key not in self.book.items:
                self.book.items[key] = row
                added += 1
        return added


class PluginTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = QApplication.instance() or QApplication([])

    def test_manager_install_verify_tamper_and_modules(self):
        with TemporaryDirectory() as tmp:
            tamper = {"on": False}

            def mock_fetch(url, stop=None):
                for entry in (PLUGINS_DIR).iterdir():
                    if not entry.is_dir():
                        continue
                    prefix = f"https://mock.local/plugins/{entry.name}/"
                    if url.startswith(prefix):
                        rel = url[len(prefix):]
                        raw = (entry / rel).read_bytes()
                        if tamper["on"] and rel == "data.json":
                            raw = bytes([raw[0] ^ 0x20]) + raw[1:]
                        return raw
                raise OSError(f"404 {url}")

            mgr = plugin_mod.PluginManager(
                Path(tmp),
                file_bases=("https://mock.local/plugins/",),
                fetcher=mock_fetch,
                local_plugins_dir=Path(tmp) / "no-local-fallback",
            )
            rows = mgr.list_plugins()
            self.assertEqual(len(rows), 18)
            self.assertEqual(len(mgr.enabled_plugins()), 0)

            # Tampered payload must fail SHA-256 verification and leave no partial install
            tamper["on"] = True
            with self.assertRaises(RuntimeError):
                mgr.install("root-affix-lab")
            self.assertIsNone(mgr.load_plugin("root-affix-lab"))

            # Verified download succeeds atomically
            tamper["on"] = False
            rec = mgr.install("root-affix-lab")
            self.assertEqual(rec["id"], "root-affix-lab")
            self.assertEqual(len(mgr.enabled_plugins()), 1)
            loaded = mgr.load_plugin("root-affix-lab")
            self.assertIsNotNone(loaded)
            self.assertGreaterEqual(len(loaded[1]["items"]), 30)

            # Toggle & uninstall
            mgr.set_enabled("root-affix-lab", False)
            self.assertEqual(len(mgr.enabled_plugins()), 0)
            mgr.set_enabled("root-affix-lab", True)
            self.assertEqual(len(mgr.enabled_plugins()), 1)

            # Built-in minimalist mode
            self.assertFalse(mgr.is_minimal_mode())
            mgr.set_minimal_mode(True)
            self.assertTrue(mgr.is_minimal_mode())
            self.assertFalse(mgr.is_module_enabled("studio"))
            mgr.set_module_enabled("studio", True)
            self.assertFalse(mgr.is_minimal_mode())

            # Offline bundle export/import + tamper rejection + custom mirror validation
            bundle = mgr.export_bundle("root-affix-lab")
            self.assertEqual(bundle["format"], plugin_mod.BUNDLE_FORMAT)
            bad_bundle = {**bundle, "sha256": "0" * 64}
            with self.assertRaises(ValueError):
                mgr.import_bundle(bad_bundle)
            with TemporaryDirectory() as offline_tmp:
                offline_mgr = plugin_mod.PluginManager(Path(offline_tmp), file_bases=(), local_plugins_dir=Path(offline_tmp) / "none")
                imp = offline_mgr.import_bundle(json.dumps(bundle, ensure_ascii=False))
                self.assertEqual(imp["id"], "root-affix-lab")
                self.assertTrue(imp.get("localImport"))
                self.assertEqual(len(offline_mgr.enabled_plugins()), 1)

            with self.assertRaises(ValueError):
                mgr.set_mirror_base("http://evil.example.com/plugins")
            with self.assertRaises(ValueError):
                mgr.set_mirror_base("https://user:pass@cdn.example.com/plugins")
            self.assertEqual(mgr.set_mirror_base("https://mirror.example.com/plugins/"), "https://mirror.example.com/plugins")
            self.assertEqual(mgr.mirror_base(), "https://mirror.example.com/plugins")
            mgr.set_mirror_base("")
            self.assertEqual(mgr.mirror_base(), "")

            # Uninstall deletes plugin folder
            self.assertTrue(mgr.uninstall("root-affix-lab"))
            self.assertFalse((Path(tmp) / "plugins" / "root-affix-lab").exists())

    def test_native_widgets_render_center_and_all_five_views(self):
        with TemporaryDirectory() as tmp:
            mgr = plugin_mod.PluginManager(
                Path(tmp),
                file_bases=(),
                local_plugins_dir=PLUGINS_DIR,
            )
            win = DummyWindow(mgr)

            # Render Plugin Center page
            center = plugin_mod.PluginsPage(win)
            center.setAttribute(Qt.WidgetAttribute.WA_DontShowOnScreen)
            center.refresh()
            center.resize(960, 700)
            center.show()
            self.app.processEvents()
            self.assertIn("18", center.hit_label.text())
            center.close()
            center.deleteLater()

            # Install one plugin of each of the 5 declarative view types & render natively
            sample_ids = [
                "root-affix-lab",     # lexicon
                "essay-templates",    # guide
                "grammar-clinic",     # grammar
                "exam-planner",       # planner
                "score-calculator",   # calculator
            ]
            for pid in sample_ids:
                mgr.install(pid)
                manifest, data = mgr.load_plugin(pid)
                ws = plugin_mod.PluginWorkspace(win, pid, manifest, data)
                ws.setAttribute(Qt.WidgetAttribute.WA_DontShowOnScreen)
                ws.resize(960, 700)
                ws.show()
                self.app.processEvents()
                labels = [lbl.text() for lbl in ws.findChildren(QLabel)]
                self.assertTrue(any(manifest["name"] in text for text in labels), f"Missing title for {pid}")
                ws.close()
                ws.deleteLater()
            self.app.processEvents()

    def test_security_helpers_and_grammar_analyzer(self):
        self.assertTrue(plugin_mod.safe_rel_path("data.json"))
        self.assertFalse(plugin_mod.safe_rel_path("../evil.json"))
        self.assertFalse(plugin_mod.safe_rel_path("/abs/path"))
        self.assertTrue(plugin_mod.safe_plugin_id("exam-planner"))
        self.assertFalse(plugin_mod.safe_plugin_id("../hack"))
        self.assertGreater(plugin_mod.compare_semver("1.2.0", "1.1.9"), 0)
        tokens, stats, advice = plugin_mod.analyze_sentence(
            "Although educators contend that tools — which evolve quickly — distract learners, evidence suggests that guidance helps."
        )
        self.assertGreaterEqual(stats["logic"], 1)
        self.assertGreaterEqual(stats["clauses"], 1)
        self.assertGreaterEqual(stats["inserts"], 1)
        self.assertTrue(tokens and advice)


if __name__ == "__main__":
    unittest.main()
