"""Offline packaging checks. No network calls or live deployment."""
import json
from pathlib import Path
import runpy
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile


host = runpy.run_path(str(Path(__file__).with_name("build-self-host.py")))
build = host["build"]
web = host["WEB"]


class SelfHostChecks(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    def test_rejects_unsafe_destinations_and_wrong_inputs_before_build(self):
        fake = self.root / "test.zip"
        fake.write_bytes(b"not an archive")
        with self.assertRaises(FileExistsError):
            build(fake, fake, None, self.root)
        with self.assertRaisesRegex(ValueError, "public web"):
            build(fake, fake, None, web / "out")
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            build(fake, fake, None, self.root / "bundle")
        self.assertEqual(list(self.root.iterdir()), [fake])

    def test_explicit_shell_and_registry_exclude_unlisted_files(self):
        # Even an existing local build tree must not get swept into the archive.
        copy = host["copy_web"]
        original = self.root / "original"
        site = self.root / "site"
        original.mkdir()
        site.mkdir()
        copy(original)
        (original / "private.json").write_text("private")
        (original / ".env").write_text("test")
        (original / "content").mkdir()
        (original / "content/old.json").write_text("old")
        copy(site, original)
        host["copy_plugins"](site)
        for name in ["private.json", ".env", "content/old.json"]:
            self.assertFalse((site / name).exists())
        self.assertEqual(len(list(site.glob("plugins/*/plugin.json"))), 18)
        self.assertEqual(len(list(site.glob("plugins/*/data.json"))), 18)
        (site / "plugins-registry.json").write_text("{}")
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            host["copy_plugins"](site)

    def test_rejects_mismatched_dictionary(self):
        site = self.root / "site"
        site.mkdir()
        host["copy_web"](site)
        (site / "content").mkdir()
        book = host["read"](site / "dicts-catalog.json")[0]
        (self.root / (book["id"] + ".json")).write_text("[]")
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            host["dictionaries"](site, self.root)

    def test_archive_is_repeatable_and_cache_revision_tracks_the_payload(self):
        def make(suffix, content):
            site = self.root / ("site" + suffix)
            out = self.root / ("output" + suffix)
            (site / "content").mkdir(parents=True)
            out.mkdir()
            for name in ["sw.js", "sync.js"]:
                host["put_text"](site / name, (web / name).read_text(encoding="utf-8"))
            host["put_text"](site / "index.html", content +
                             '<link href="./styles.css"><script src="./sync.js"></script>'
                             '<a href="https://example.org/other.js">external</a>')
            host["put_text"](site / "content/papers-index.json", "[]")
            revision, files = host["stamp"](site)
            host["package"](site, out, revision, files)
            archive = next(out.glob("*.zip"))
            with ZipFile(archive) as zipped:
                self.assertEqual(set(zipped.namelist()), set(files))
                self.assertIn("index.html", zipped.namelist())
                self.assertIn(revision, zipped.read("sw.js").decode())
                html = zipped.read("index.html").decode()
                self.assertIn(f'./styles.css?vf={revision}"', html)
                self.assertIn(f'./sync.js?vf={revision}"', html)
                self.assertIn('href="https://example.org/other.js"', html)
                self.assertIn(revision, zipped.read("assets-config.js").decode())
                for name in files:
                    self.assertEqual(host["digest"](site / name), files[name])
            meta = json.loads((out / "BUILD.json").read_text(encoding="utf-8"))
            self.assertEqual(meta["files"], len(files))
            return revision, host["digest"](archive)

        first = make("a", "app")
        self.assertEqual(first, make("b", "app"))
        changed = make("c", "new")
        self.assertNotEqual(first[0], changed[0])
        self.assertNotEqual(first[1], changed[1])


if __name__ == "__main__":
    unittest.main()
