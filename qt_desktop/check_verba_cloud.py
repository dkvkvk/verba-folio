"""Synthetic, entirely offline Qt/transport tests. See scripts/cloud-interop.cjs for the real API."""
import copy
import hashlib
import json
import os
from pathlib import Path
import threading
import time
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
import httpx
from PySide6.QtCore import QThread, QTimer, Qt
from PySide6.QtWidgets import QPushButton, QScrollArea

from cloud_sync import LAN_FORMAT, SYNC_FORMAT, decrypt_payload, encrypt_payload, loaded_web_records
from desktop_main import Window, create_application
from verba_cloud import CloudError, VerbaClient, endpoint, synchronize
from verba_merge import business, merge, recover, recoverable, validate
from verba_panel import CloudPanel

SECRET = "a local test passphrase"
GRANT = dict(archive="a"*32, device="b"*32, access="c"*43, refresh="d"*43, expires_in=900)
TAG = '"' + "c"*32 + '"'
SECOND = '"' + "e"*32 + '"'


def sample(word="paper", note="first", stamp=4, deleted=False):
    return validate(dict(format=SYNC_FORMAT, snapshot=dict(format=LAN_FORMAT, study=None,
                         vocabulary=[dict(term=word, meaning="test", updated_at=stamp)]),
                         web_records=dict(notes=[dict(uid="q", note=note, updated_at=stamp, deleted=deleted)])))


def client(handler):
    api = VerbaClient("http://127.0.0.1:8787", transport=httpx.MockTransport(handler))
    api.accept(GRANT)
    return api


class Transport(unittest.TestCase):
    def test_revoke_distinguishes_expired_record_from_missing_endpoint(self):
        key = "e" * 32
        api = client(lambda _: httpx.Response(404, json={"error": "unknown_device"}))
        self.assertIs(api.revoke(key), False)
        broken = client(lambda _: httpx.Response(404, text="Not Found"))
        with self.assertRaises(CloudError):
            broken.revoke(key)
        with self.assertRaises(ValueError):
            client(lambda _: httpx.Response(200, json={"ok": False})).revoke(key)

    def setUp(self):
        self.local = sample()
        self.puts = []
        self.options = dict(read=lambda: copy.deepcopy(self.local), commit=self.commit, confirm=lambda _: True,
                            repeat=SECRET)

    def commit(self, before, value):
        self.assertEqual(business(self.local), before)
        self.local = value
        return True

    def test_email_verification_and_login(self):
        def service(req):
            if req.url.path.endswith("/registration"):
                return httpx.Response(200, json={"email_required": True})
            body = json.loads(req.content)
            if req.url.path.endswith("/email-code"):
                self.assertEqual(body, {"email": "mail@example.org", "code": "invite-example"})
                return httpx.Response(200, json={"ok": True})
            if req.url.path.endswith("/register"):
                self.assertEqual(body["email_code"], "012345")
                self.assertEqual(body["email"], "mail@example.org")
            else:
                self.assertNotIn("email_code", body)
                self.assertEqual(body["username"], "mail@example.org")
            return httpx.Response(200, json=GRANT)
        for register in (True, False):
            client = VerbaClient("https://sample.invalid", transport=httpx.MockTransport(service))
            if register:
                self.assertTrue(client.email_required())
                client.email_code("invite-example", "mail@example.org")
                client.account("example", "mock-only", "Qt", "invite-example", "mail@example.org", "012345")
            else:
                client.account("mail@example.org", "mock-only", "Qt")

    def test_account_key_first_sync_and_legacy_isolation(self):
        key = "f" * 64
        key_id = hashlib.sha256(key.encode()).hexdigest()
        def service(req):
            if req.url.path.endswith("/key"):
                return httpx.Response(200, json=dict(key=key, key_id=key_id, archive=GRANT["archive"]))
            if req.method == "PUT":
                self.assertEqual(req.headers["X-Verba-Key-Id"], key_id)
                self.puts.append(decrypt_payload(json.loads(req.content), key))
                return httpx.Response(200, json={"version": 1}, headers={"ETag": TAG})
            return httpx.Response(204, headers={"X-Archive-State": "empty"})
        api = client(service)
        api.accept(dict(GRANT, sync_mode="account"))
        self.assertTrue(synchronize(api, "", automatic=True, **dict(self.options, confirm=self.fail))["sent"])
        self.assertEqual(business(self.puts[0]), business(self.local))
        self.assertNotIn(key, json.dumps(api.grant))
        legacy = client(service)
        legacy.accept(dict(GRANT, sync_mode="passphrase"))
        with self.assertRaises(ValueError):
            synchronize(legacy, "", **self.options)
        with self.assertRaises(ValueError):
            legacy.account_secret()

    def test_origin_envelope_and_ambiguous_errors(self):
        for bad in ("http://not-local.test", "https://u@test", "https://host/path", "https://host#test",
                    "http://127.0.0.1:8000?x=y"):
            with self.assertRaises(ValueError):
                endpoint(bad)
        for response in (httpx.Response(404), httpx.Response(302, headers={"Location": "https://example.invalid"}),
                         httpx.Response(204), httpx.Response(200, json=self.local, headers={"ETag": TAG}),
                         httpx.Response(200, json={}, headers={"ETag": "W/"+TAG}), httpx.Response(304)):
            with self.assertRaises((CloudError, ValueError)):
                client(lambda r: response).pull(SECRET)
        for doc in (dict(self.local, version="12.0.0"), dict(self.local, future=1),
                    dict(self.local, web_records={"vocabulary": []}), dict(self.local, web_records={"v6": []})):
            with self.assertRaises(ValueError):
                validate(doc)
        api = client(lambda r: httpx.Response(429, headers={"Retry-After": "95"}))
        with self.assertRaises(CloudError) as error:
            api.pull(SECRET)
        self.assertGreaterEqual(error.exception.delay, 95)
        with self.assertRaises(CloudError):
            api.pull(SECRET)

    def test_offline_replay_and_no_duplicate_versions(self):
        remote = {}
        def serve(req):
            self.assertNotIn(SECRET.encode(), req.content)
            if req.method == "GET":
                if remote:
                    self.assertEqual(req.headers["If-None-Match"], TAG)
                    return httpx.Response(304, headers={"ETag": TAG})
                return httpx.Response(204, headers={"X-Archive-State": "empty"})
            self.puts.append((req.headers["Idempotency-Key"], req.content))
            if len(self.puts) == 1:
                raise httpx.ReadTimeout("offline")
            self.assertEqual(req.headers["If-None-Match"], "*")
            remote.update(json.loads(req.content))
            return httpx.Response(200, json={"version": 1}, headers={"ETag": TAG})
        api = client(serve)
        with self.assertRaises(CloudError):
            synchronize(api, SECRET, **self.options)
        self.assertTrue(synchronize(api, SECRET, **self.options)["clean"])
        self.assertEqual(self.puts[0], self.puts[1])
        with self.assertRaises(ValueError):
            api.pull("not the passphrase")
        self.assertFalse(synchronize(api, SECRET, **self.options)["sent"])
        self.assertEqual(len(self.puts), 2)

    def test_cas_edits_storage_failure_and_approval(self):
        remote = encrypt_payload(sample("river", "remote", 7), SECRET)
        updated = encrypt_payload(sample("third", "parallel", 9), SECRET)
        def serve(req):
            second = len(self.puts) > 0
            if req.method == "GET":
                return httpx.Response(200, json=updated if second else remote,
                                      headers={"ETag": SECOND if second else TAG})
            self.puts.append(json.loads(req.content))
            self.assertEqual(req.headers["If-Match"], SECOND if second else TAG)
            if not second:
                return httpx.Response(412)
            self.local["web_records"]["notes"][0].update(note="newer", updated_at=11)
            return httpx.Response(200, json={"version": 3}, headers={"ETag": '"'+"f"*32+'"'})
        api = client(serve)
        with self.assertRaises(OSError):
            synchronize(api, SECRET, **dict(self.options, commit=lambda *_: (_ for _ in ()).throw(OSError())))
        self.assertIsNone(synchronize(api, SECRET, **dict(self.options, confirm=lambda _: False)))
        self.assertFalse(self.puts)
        result = synchronize(api, SECRET, **self.options)
        self.assertFalse(result["clean"])
        saved = decrypt_payload(self.puts[-1], SECRET)
        self.assertEqual(saved["web_records"]["notes"][0]["note"], "parallel")
        self.assertEqual({w["term"] for w in saved["snapshot"]["vocabulary"]}, {"paper", "river", "third"})
        self.assertEqual(self.local["web_records"]["notes"][0]["note"], "newer")

    def test_deletions_in_either_direction_require_explicit_preview(self):
        live, deleted = sample(), sample(stamp=99, deleted=True)
        for self.local, other, key in ((live, deleted, "deleted"), (deleted, live, "remote_deleted")):
            remote = encrypt_payload(other, SECRET)
            def serve(req):
                self.assertEqual(req.method, "GET")
                return httpx.Response(200, json=remote, headers={"ETag": TAG})
            api = client(serve)
            with self.assertRaisesRegex(ValueError, "删除"):
                synchronize(api, SECRET, automatic=True, **self.options)
            previews = []
            self.assertIsNone(synchronize(api, SECRET, **dict(self.options, confirm=previews.append)))
            self.assertEqual(previews[0][key], 1)

    def test_history_restores_one_newer_than_tombstone(self):
        old = sample()
        # Older clients omitted this flag on live records.
        old["web_records"]["notes"][0].pop("deleted")
        current = sample("later", "", 100, True)
        choices = recoverable(old, current)
        selected = next(c for c in choices if c[0] == "notes")
        result = recover(current, selected)
        self.assertEqual(result["web_records"]["notes"][0]["note"], "first")
        self.assertFalse(result["web_records"]["notes"][0].get("deleted"))
        self.assertEqual([r["term"] for r in result["snapshot"]["vocabulary"]], ["later"])
        self.assertEqual(business(merge(result, current)), business(result))
        self.assertEqual(business(merge(current, result)), business(result))

    def test_edit_during_commit_is_included_before_upload(self):
        remote = encrypt_payload(sample("river", "remote", 7), SECRET)
        def serve(req):
            if req.method == "GET":
                return httpx.Response(200, json=remote, headers={"ETag": TAG})
            self.puts.append(decrypt_payload(json.loads(req.content), SECRET))
            return httpx.Response(200, json={"version": 2}, headers={"ETag": SECOND})
        def commit(before, result):
            self.commit(before, copy.deepcopy(result))
            self.local["web_records"]["notes"][0].update(note="new edit", updated_at=10)
            return business(self.local)
        result = synchronize(client(serve), SECRET, **dict(self.options, commit=commit))
        self.assertTrue(result["clean"])
        self.assertEqual(len(self.puts), 1)
        self.assertEqual(self.puts[0]["web_records"]["notes"][0]["note"], "new edit")


class Gui(unittest.TestCase):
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
        self.c = self.window.verba

    def tearDown(self):
        self.window.close()
        self.wait(lambda: not self.c.job)
        self.assertFalse(any(t.isActive() for t in self.window.findChildren(QTimer)))
        self.window.deleteLater()
        self.app.processEvents()

    def wait(self, check):
        deadline = time.monotonic() + 18
        while time.monotonic() < deadline:
            self.app.processEvents()
            if check():
                return
            time.sleep(.01)
        self.fail(self.c.message)

    def test_interruption_replays_without_overwriting_later_edits(self):
        p = self.c.profile
        local = p.read()
        merged = merge(local, sample("interruptedword"))
        with patch("cloud_sync.write_json", side_effect=OSError("fail after wordbook")):
            with self.assertRaises(OSError):
                p.commit(business(local), merged)
        self.assertTrue(p.journal.exists())
        self.window.book.merge([dict(term="lateredit", meaning="kept")])
        reopened = Window(self.path)
        try:
            self.assertFalse(p.journal.exists())
            self.assertIn("lateredit", reopened.book.items)
            self.assertIn("interruptedword", reopened.book.items)
            self.assertEqual(loaded_web_records(reopened)["notes"][0]["note"], "first")
            reopened.verba.profile.resume()
            self.assertEqual(len(loaded_web_records(reopened)["notes"]), 1)
        finally:
            reopened.close()
            reopened.deleteLater()

    def test_pending_study_replays_once_when_bank_opens_and_retries_failure(self):
        p, api = self.c.profile, self.window.api
        study = dict(format="cet6-backup", version=1, sessions=[], wrong_book=[], favorites=[],
                     text_marks=[], manual_fixes=[], notes=[dict(uid="q", text="saved", updated_at="2026-01-01")])
        local = p.read()
        remote = sample("stagedword")
        remote["snapshot"]["study"] = study
        self.assertTrue(p.commit(business(local), merge(local, remote)))
        self.assertIn("stagedword", self.window.book.items)
        self.assertEqual(p.read()["snapshot"]["study"], study)
        self.assertFalse(p.journal.exists())
        imports = []
        def request(route, *args, **kwargs):
            if route == "backup/export":
                return copy.deepcopy(study)
            self.assertEqual(route, "backup/import")
            imports.append(kwargs["data"]["data"])
            if len(imports) == 1:
                raise RuntimeError("待导入试卷尚未就绪")
            return {"imported": {"sessions": 0}}
        with (patch.object(api, "client", object()), patch.object(api, "request", side_effect=request),
              patch.object(self.window, "refresh_synced_theme")):
            with self.assertRaises(RuntimeError):
                p.read()
            self.assertTrue(p.staged.is_file())
            self.assertEqual(p.read()["snapshot"]["study"], study)
            p.resume()
            self.assertFalse(p.staged.exists())
            self.assertEqual(imports, [study, study])
            p.staged.write_text("null", encoding="utf-8")
            with self.assertRaises(ValueError):
                p.resume()
            self.assertTrue(p.staged.exists())

    def test_switched_account_discards_queued_actions_and_logout_results(self):
        c = self.c
        for logout in (False, True):
            original = c.client = client(lambda _: None)
            replacement = client(lambda _: None)
            called, started, pause = [], threading.Event(), threading.Event()
            def work(main):
                started.set()
                pause.wait(5)
                main(lambda: called.append("old write"))
            self.assertTrue(c.perform(original, work, lambda _: called.append("old result"), logout=logout))
            self.wait(started.is_set)
            c.client = replacement
            c.message = "new account"
            pause.set()
            self.wait(lambda: not c.job)
            self.assertIs(c.client, replacement)
            self.assertEqual(c.message, "new account")
            self.assertEqual(called, [])
            self.assertFalse(self.window.cloud_gate.busy)

    def test_controller_runs_off_gui_and_discards_closed_or_switched_results(self):
        for switch in (False, True):
            c = self.c
            panel = CloudPanel(self.window)
            panel.show()
            log = []
            pause = threading.Event()
            original = self.window.book.path
            def work(main):
                worker = QThread.currentThread() != self.app.thread()
                main(lambda: log.append(worker and QThread.currentThread() == self.app.thread()))
                pause.wait(5)
                main(lambda: log.append(False))
            self.assertTrue(c.perform(client(lambda _: None), work, lambda _: log.append(False), owner=panel))
            self.wait(lambda: log)
            if switch:
                self.window.book.path = original.parent / "another" / original.name
            else:
                panel.reject()
            pause.set()
            self.wait(lambda: not c.job)
            self.window.book.path = original
            self.assertEqual(log, [True])
            self.assertFalse(self.window.cloud_gate.busy)
            panel.close()
            panel.deleteLater()

    def test_automatic_restore_first_sync_remote_deletion_and_switch(self):
        key = "1" * 64
        db = dict(tag=None, puts=0, gets=0)
        def service(req):
            if req.url.path.endswith("/refresh"):
                return httpx.Response(200, json=dict(GRANT, sync_mode="account", username="learner"))
            if req.url.path.endswith("/key"):
                return httpx.Response(200, json=dict(key=key, archive=GRANT["archive"],
                                                      key_id=hashlib.sha256(key.encode()).hexdigest()))
            if req.method == "PUT":
                db.update(tag=TAG, puts=db["puts"]+1, wire=json.loads(req.content))
                return httpx.Response(200, json={"version": 1}, headers={"ETag": TAG})
            db["gets"] += 1
            if not db["tag"]:
                return httpx.Response(204, headers={"X-Archive-State": "empty"})
            if db["tag"] == req.headers.get("If-None-Match"):
                return httpx.Response(304, headers={"ETag": db["tag"]})
            return httpx.Response(200, json=db["wire"], headers={"ETag": db["tag"]})

        c = self.c
        c.client = VerbaClient("http://127.0.0.1:8787", GRANT, transport=httpx.MockTransport(service))
        c.activate()
        panel = CloudPanel(self.window)
        panel.setModal(True)
        panel.show()
        self.app.processEvents()
        self.assertFalse(panel.sync_button.isVisible() or panel.secret.isVisible())
        self.assertTrue(c.client.resolving_mode)
        try:
            with patch.object(panel, "confirm", side_effect=AssertionError("automatic preview")):
                self.wait(lambda: not c.job and c.digest)
                self.assertTrue(c.automatic)
                self.assertEqual(db["puts"], 1)
                # No local change. The periodic check must still pick up another device.
                live = merge(decrypt_payload(db["wire"], key), sample("remote", "added", 100))
                db.update(tag=SECOND, wire=encrypt_payload(live, key))
                c.next_check = 0
                c.poll()
                self.wait(lambda: not c.job and "remote" in self.window.book.items)
                changed = merge(live, sample("remote", "added", 200, deleted=True))
                db.update(tag=TAG, wire=encrypt_payload(changed, key))
                c.next_check = 0
                c.poll()
                self.wait(lambda: not c.job and db["gets"] >= 3)
                self.assertFalse(c.failed, c.message)
                self.assertTrue(loaded_web_records(self.window)["notes"][0]["deleted"])
                self.assertEqual(db["puts"], 1)
                c.reset()
                c.client = client(service)
                c.client.grant = dict(GRANT, archive="e"*32, sync_mode="account")
                c.activate()
                self.assertTrue(c.other_owner)
                self.assertFalse(c.can_auto())
        finally:
            panel.close()
            panel.deleteLater()

    def test_revoke_only_selected_session_and_keep_local_study(self):
        other = "e" * 32
        deleted = []
        expired = False
        def service(req):
            if expired:
                return httpx.Response(401, json={"error": "sign_in_again"})
            if req.method == "DELETE":
                deleted.append(req.url.path)
                return httpx.Response(200, json={"ok": True})
            return httpx.Response(200, json={"devices": [
                dict(id=other, name="Android 平板", seen=200),
                dict(id=GRANT["device"], name="Windows 桌面", seen=100)]})
        c = self.c
        c.client = client(service)
        c.client.accept(dict(GRANT, sync_mode="account", username="学习者"))
        with self.assertRaises(ValueError):
            c.client.revoke(GRANT["device"])
        panel = CloudPanel(self.window)
        panel.show()
        try:
            panel.sync_toggle.click()
            panel.device_button.click()
            self.wait(lambda: not c.job)
            self.assertEqual(panel.listing.count(), 2, c.message)
            self.assertIn("当前设备", panel.listing.currentItem().text())
            self.assertFalse(panel.action.isEnabled())
            panel.listing.setCurrentRow(1)
            self.assertTrue(panel.action.isEnabled())
            with patch("verba_panel.choose", return_value=False):
                panel.action.click()
            self.assertFalse(deleted)
            with patch("verba_panel.choose", return_value=True):
                panel.action.click()
            self.wait(lambda: not c.job)
            self.assertEqual(deleted, ["/v1/devices/" + other])
            self.assertEqual(panel.listing.count(), 1)
            self.assertTrue(c.linked)
            before = copy.deepcopy(self.window.book.items)
            expired = True
            panel.device_button.click()
            self.wait(lambda: not c.job)
            self.assertFalse(c.linked)
            self.assertFalse(panel.listing.count())
            self.assertEqual(self.window.book.items, before)
        finally:
            panel.close()
            panel.deleteLater()

    def test_fields_match_archive_mode(self):
        self.c.client = client(lambda _: self.fail("render must be offline"))
        self.c.client.accept(dict(GRANT, sync_mode="account", username="学习者"))
        panel = CloudPanel(self.window)
        panel.show()
        self.app.processEvents()
        self.assertFalse(panel.sync_button.isVisible())
        self.assertIn("学习者", panel.account.text())
        self.assertFalse(panel.secret.isVisible() or panel.repeat.isVisible() or panel.remember.isVisible())
        self.assertFalse(panel.remove.isVisible())
        compact = panel.height()
        panel.sync_toggle.click()
        self.assertTrue(panel.remove.isVisible())
        self.assertGreater(panel.height(), compact)
        panel.sync_toggle.click()
        self.assertEqual(panel.height(), compact)
        self.c.client = client(lambda _: self.fail("render must be offline"))
        self.c.client.accept(dict(GRANT, sync_mode="passphrase"))
        panel.render()
        self.assertTrue(panel.secret.isVisible())
        self.assertFalse(panel.repeat.isVisible())
        panel.close()
        panel.deleteLater()

    def test_account_backup_preview_uses_current_key_without_prompt(self):
        self.c.client = client(lambda _: self.fail("import must be offline"))
        self.c.client.accept(dict(GRANT, sync_mode="account"))
        self.c.client.account_key = "c" * 64
        path = self.path / "verba-before-account-recovery.json"
        path.write_text(json.dumps(encrypt_payload(sample("recovered"), self.c.client.account_key)), encoding="utf-8")
        with patch("desktop_main.QFileDialog.getOpenFileName", return_value=(str(path), "")), \
             patch("desktop_main.QInputDialog.getText", side_effect=AssertionError("unexpected password form")), \
             patch("desktop_main.ImportDialog.exec", return_value=0) as confirm:
            self.window.preferences.import_backup()
        confirm.assert_called_once()
        self.assertNotIn("recovered", self.window.book.items)

    def test_narrow_sign_in_and_sync(self):
        c = self.c
        self.assertEqual(self.window.account_entry.text(), "登录 / 注册")
        panel = CloudPanel(self.window)
        self.assertEqual(panel.windowTitle(), "登录与注册")
        panel.resize(508, 470)
        panel.show()
        def check():
            self.app.processEvents()
            scroll = panel.findChild(QScrollArea)
            self.assertEqual(scroll.horizontalScrollBar().maximum(), 0)
            for b in panel.findChildren(QPushButton):
                if b.isVisibleTo(panel):
                    self.assertGreaterEqual(b.width(), b.fontMetrics().horizontalAdvance(b.text()))
        check()
        self.assertTrue(panel.username.isVisible() and panel.password.isVisible())
        self.assertFalse(panel.submit.isEnabled())
        self.assertFalse(panel.remove.isVisible())
        self.assertFalse(hasattr(panel, "url") or hasattr(panel, "advanced"))
        panel.email_required = True
        for mode in (1, 2, 0):
            panel.password.setText("mock-only")
            panel.password.toggle.click()
            self.assertEqual(panel.password.echoMode(), panel.password.EchoMode.Normal)
            panel.links[mode].click()
            self.assertEqual(panel.password.echoMode(), panel.password.EchoMode.Password)
            self.assertEqual(panel.mode, mode)
            self.assertFalse(panel.links[mode].isVisible())
            self.assertFalse(panel.password.text())
            self.assertEqual(panel.code.isVisible(), mode != 0)
            self.assertEqual(panel.send.isVisible(), mode == 1)
            self.assertEqual(panel.email.isVisible(), mode == 1)
            self.assertEqual(panel.pin.isVisible(), mode == 1)
            if mode:
                self.assertEqual(panel.code.accessibleName(), "邀请码" if mode == 1 else "恢复码")
            check()
        payload = encrypt_payload(sample("extra"), SECRET)
        def service(req):
            if req.url.path.endswith("/delete"):
                ok = json.loads(req.content)["password"] == "Synthetic-login-only"
                return httpx.Response(200 if ok else 400, json={"ok": ok})
            if req.url.path.endswith("/login"):
                return httpx.Response(200, json=GRANT)
            if req.method == "PUT":
                return httpx.Response(200, json={"version": 2}, headers={"ETag": SECOND})
            return httpx.Response(200, json=payload, headers={"ETag": TAG})
        api = VerbaClient("https://red2blue.xyz", transport=httpx.MockTransport(service))
        panel.username.setText("sample")
        panel.password.setText("Synthetic-login-only")
        with patch("verba_panel.VerbaClient", return_value=api) as connect:
            self.assertTrue(panel.submit.isEnabled())
            panel.password.returnPressed.emit()
            self.wait(lambda: not c.job)
            connect.assert_called_once_with("https://red2blue.xyz")
        self.assertTrue(c.linked, c.message)
        self.assertNotIn("https://", panel.account.text())
        self.assertFalse(panel.password.text())
        check()
        self.assertFalse(panel.remove.isVisible())
        panel.sync_toggle.click()
        self.assertTrue(panel.remove.isVisible())
        panel.secret.setText(SECRET)
        with patch.object(panel, "confirm", return_value=True):
            panel.sync_button.click()
            self.wait(lambda: not c.job)
        self.assertIn("extra", self.window.book.items, c.message)
        self.assertFalse(c.dirty, c.message)
        self.assertTrue(c.automatic)
        self.assertEqual(c.profile.device.exists(), os.name == "nt")
        if os.name == "nt":
            protected = c.profile.device.read_text(encoding="utf-8")
            self.assertNotIn(SECRET, protected)
            self.assertNotIn(GRANT["refresh"], protected)
            from assistant import protect
            stored = json.loads(protect(json.loads(protected), decrypt=True))
            self.assertEqual(stored["secret"], "")
            self.assertEqual(stored["grant"]["device"], GRANT["device"])
        self.assertNotIn(SECRET, self.window.settings.read_text(encoding="utf-8"))
        with patch.object(panel, "current_password", return_value=("wrong", True)), patch("verba_panel.choose", return_value=True):
            panel.remove.click()
            self.wait(lambda: not c.job)
            self.assertTrue(c.linked)
        with patch.object(panel, "current_password", return_value=("Synthetic-login-only", True)), patch("verba_panel.choose", return_value=True):
            panel.remove.click()
            self.wait(lambda: not c.job)
            self.assertFalse(c.linked, c.message)
            self.assertFalse(c.profile.device.exists())
            self.assertIn("extra", self.window.book.items)
        panel.close()
        panel.deleteLater()


if __name__ == "__main__":
    unittest.main()
