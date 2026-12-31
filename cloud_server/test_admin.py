import secrets
import socket
import sqlite3
import struct
import sys
import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

from unittest.mock import Mock, patch

from . import mail_channels, mail_probe
from .admin import TTL, AdminStore, admin_for, initialize
from .api import app_for
from .admin_factors import authenticator
from .mail_channels import Limited, Source
from .mail_connections import MailConnections
from .store import Problem, Store, digest
from .test_api import wire

ORIGIN = "https://admin.example.invalid"


class AdminTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "existing.sqlite"
        self.now = 1700000000
        clock = lambda: self.now
        self.sync = Store(self.path, clock=clock)
        self.store = AdminStore(self.path, clock)
        self.setup = secrets.token_urlsafe(24)
        self.encoded = self.path.with_name("passkey.json")
        initialize(self.encoded, digest(self.setup), self.now)
        self.encoded.chmod(0o600)
        self.app = admin_for(self.store, ORIGIN, self.encoded, clock=clock)
        self.client = TestClient(self.app, base_url=ORIGIN, headers={"Origin": ORIGIN})
        self.addCleanup(self.client.close)

    def call(self, path, status=200, **params):
        result = self.client.post("/api/" + path, json=params)
        self.assertEqual(result.status_code, status, result.text)
        return result.json()

    def login(self):
        # Real WebAuthn registration and assertion are covered by check-cloud-admin-browser.
        with patch("cloud_server.admin.Passkeys.finish"):
            return self.client.post("/api/login", json={"ticket":"fixture","credential":{}})

    def test_password_needs_new_passkey_and_totp_rejects_replay(self):
        password = secrets.token_hex(16)
        params = dict(password=password, credential={}, ticket="test")
        self.call("setup-password", 401, **params)
        self.login()
        self.call("setup-password", 403, **params)
        with patch("cloud_server.admin.Passkeys.read", return_value=(object(), None)):
            self.call("setup-password", 401, **params)
            with patch("cloud_server.admin.Passkeys.finish"):
                data = self.call("setup-password", **params)
        self.assertFalse(self.call("methods")["password"])
        otp = authenticator(data["secret"])
        pin = otp.generate(self.now).decode()
        self.call("confirm-password", 400, pin="x")
        self.call("confirm-password", pin=pin)
        self.assertTrue(self.call("overview")["passwordEnabled"])
        self.call("logout")
        self.call("password", 401, password="incorrect")
        ticket = self.call("password", password=password)["ticket"]
        self.call("overview", 401)
        self.call("totp", 400, ticket=ticket, pin=pin)
        self.now += 30
        pin = otp.generate(self.now).decode()
        self.call("totp", ticket=ticket, pin=pin)
        self.call("overview")
        self.call("totp", 400, ticket=ticket, pin=pin)
        self.assertNotIn(password, Path(str(self.encoded) + ".admin-auth").read_text())
        with TestClient(admin_for(self.store, ORIGIN, self.encoded, clock=lambda: self.now),
                        base_url=ORIGIN, headers={"Origin": ORIGIN}) as restarted:
            ticket = restarted.post("/api/password", json={"password": password}).json()["ticket"]
            self.assertEqual(restarted.post("/api/totp", json={"ticket": ticket, "pin": pin}).status_code, 400)
            self.now += 121
            self.assertEqual(restarted.post("/api/totp", json={"ticket": ticket, "pin": otp.generate(self.now).decode()}).status_code, 400)

    def test_isolated_host_and_session(self):
        res = self.client.get("/")
        self.assertIn("管理台", res.text)
        self.assertIn("frame-ancestors 'none'", res.headers["content-security-policy"])
        self.assertEqual(res.headers["cache-control"], "no-store")
        with TestClient(app_for(self.sync)) as public:
            self.assertEqual(public.post("/api/invites", json={}).status_code, 404)
        for endpoint in ["overview", "invites", "invites/revoke", "mail", "mail/activity", "mail/update", "mail/test", "mail/connect",
                         "mail/clients/create", "mail/clients/update", "mail/clients/rotate", "mail/clients/delete"]:
            self.call(endpoint, 401)
        self.call("login", 400, password="wrong")
        self.call("begin", 401, setup="wrong")
        res = self.login()
        for field in ("__Host-vf-admin", "Secure", "HttpOnly", "SameSite=strict", "Path=/"):
            self.assertIn(field, res.headers["set-cookie"])
        self.assertNotIn("Domain=", res.headers["set-cookie"])
        old_cookie = res.headers["set-cookie"].split(";")[0]
        for headers in ({"Origin": "https://red2blue.xyz"}, {"Host": "red2blue.xyz"}):
            self.assertEqual(self.client.post("/api/invites", headers=headers, json={}).status_code, 403)
        with TestClient(self.app, base_url=ORIGIN) as other:
            self.assertEqual(other.post("/api/invites", json={}).status_code, 403)
        for endpoint in ["/docs", "/openapi.json", "/v1/accounts/delete", "/api/accounts/delete"]:
            self.assertEqual(self.client.post(endpoint, json={}).status_code, 404)
        self.call("logout")
        self.assertEqual(self.client.post("/api/overview", json={}, headers={"Cookie": old_cookie}).status_code, 401)
        self.login()
        self.now += TTL
        self.call("overview", 401)

    def test_activity_matches_meters_and_never_discloses_addresses_or_internal_keys(self):
        self.login()
        app = self.call("mail/clients/create", name="习题库")
        cid = app["client"]["id"]
        with self.sync.transaction() as (db, now):
            db.executemany("INSERT INTO mail_delivery VALUES(?,?,?,?)", [
                (now, "test:private", "sender", "failed"),
                (now, "app:" + cid + ":private", "resend", "limited"),
                (now, "cloudmail:private", "resend", "accepted"),
                (now, "private-code", "resend", "accepted"),
                (now - 86400, "private-old", "sender", "pending"),
                (now - 31 * 86400, "private-expired", "resend", "limited")])
            db.executemany("INSERT INTO mail_sends VALUES(?,?,?)",
                           [(now, key, "hidden@example.org") for key in ("private-code", "private-legacy")])
        result = self.call("mail/activity")
        self.assertEqual(result["total"], 5)
        for protected in ("private", "hidden", "@", app["secret"], cid, app["client"]["keyPrefix"]):
            self.assertNotIn(protected, str(result))
        self.assertEqual(self.call("mail/activity", days=31)["total"], 6)
        self.assertEqual(self.call("mail/activity", outcome="unknown")["total"], 1)
        self.assertEqual(self.call("mail/activity", source="test", provider="sender")["total"], 1)
        self.assertEqual(self.call("mail/activity", source="apps")["total"], 2)
        self.assertEqual(self.call("mail/activity", source="legacy")["total"], 1)
        self.assertEqual(self.call("mail/activity", source="code", outcome="accepted")["total"], 1)
        item = self.call("mail/activity", source="app:" + cid, provider="resend")["items"][0]
        self.assertEqual(item, dict(ts=self.now, provider="resend", source="app", outcome="limited", application="习题库"))
        channels = self.call("mail")["channels"]
        for field, outcome in (("failed", "problems"), ("accepted", "accepted"), ("usedDay", "")):
            self.assertEqual(sum(c[field] for c in channels), self.call("mail/activity", outcome=outcome)["total"])
        self.call("mail/clients/delete", id=cid)
        self.assertEqual(self.call("mail/activity", source="app:" + cid)["items"][0]["application"], "")
        with self.sync.transaction() as (db, now):
            db.executemany("INSERT INTO mail_delivery VALUES(?,?,'sender','accepted')",
                           ((now - i, f"test:{i}") for i in range(1, 22)))
        first = self.call("mail/activity", source="test", outcome="accepted")
        last = self.call("mail/activity", source="test", outcome="accepted", page=999)
        self.assertEqual(last["page"], 2)
        self.assertEqual([r["ts"] for r in first["items"] + last["items"]], [self.now - i for i in range(1, 22)])
        for bad in (dict(page=0), dict(days=True), dict(days=60), dict(provider=[]), dict(source="app:bad"),
                    dict(outcome="error"), dict(address="private")):
            self.call("mail/activity", 400, **bad)

    def test_edit_channel_budgets_before_connection_and_after_restart(self):
        self.login()
        state = self.call("mail")
        for channel in list(state["channels"]):
            provider = channel["id"]
            state = self.call("mail/update", revision=state["revision"], id=provider, daily=300, monthly=8000)
        self.assertTrue(all(not r["active"] and (r["daily"], r["monthly"]) == (300, 8000)
                            for r in state["channels"]))
        self.call("mail/update", 409, id="mailtrap", position=1, enabled=True,
                  daily=300, monthly=8000, revision=state["revision"])
        sources = {"mailtrap": Source("mail@example.org", 20, 200, None)}
        with TestClient(app_for(self.sync, mail_sender=sources)):
            row = next(r for r in self.call("mail")["channels"] if r["id"] == "mailtrap")
            self.assertTrue(row["configured"])
            self.assertFalse(row["active"])
            self.assertEqual((row["daily"], row["monthly"]), (300, 8000))
            self.assertEqual((row["defaultDay"], row["defaultMonth"]), (20, 200))

    def test_quota_update_is_atomic_and_applies_to_real_reservations(self):
        self.login()
        sources = {"resend": Source("mail@example.org", 90, 2700, None)}
        with TestClient(app_for(self.sync, mail_sender=sources)):
            with self.sync.transaction() as (db, now):
                db.executemany("INSERT INTO mail_delivery VALUES(?,?,'resend','accepted')",
                               [(now, str(i)) for i in range(90)])
            initial = self.call("mail")
            self.assertFalse(initial["channels"][0]["available"])
            params = dict(revision=initial["revision"], id="resend", daily=120, monthly=4000)
            updated = self.call("mail/update", **params)
            self.assertTrue(updated["channels"][0]["available"])
            self.assertEqual(updated["channels"][1:], initial["channels"][1:])
            self.assertEqual(self.call("mail/update", 409, **params)["error"], "mail_changed")
            with self.sync.transaction() as (db, now):
                self.assertEqual(mail_channels.reserve(db, now, "next", sources, now), "resend")
            params["revision"] = updated["revision"]
            for day, month in [(0, 15), (1, 0), (14, 13), (True, 50), ("1", 50), (1, 1.5), (1, 1000001)]:
                self.assertEqual(self.call("mail/update", 400, **dict(params, daily=day, monthly=month))["error"],
                                 "mail_limits")
            self.assertEqual(self.call("mail/update", 409, **dict(params, daily=91))["error"], "mail_last")
            row = self.call("mail")["channels"][0]
            self.assertEqual((row["daily"], row["monthly"], row["usedDay"], row["usedMonth"]), (120, 4000, 91, 91))
        with TestClient(app_for(self.sync, mail_sender=sources)):
            self.assertEqual(self.call("mail")["channels"][0], row)
            state = self.call("mail/update", **dict(params, daily=92, monthly=4000))
            self.assertEqual(state["channels"][0]["usedDay"], 91)
            self.now += 86401
            self.login()
            restored = self.call("mail/update", id="resend", daily=90, monthly=2700, revision=state["revision"])
            self.assertEqual((restored["channels"][0]["usedDay"], restored["channels"][0]["usedMonth"]), (0, 91))

    @unittest.skipUnless(sys.platform.startswith("linux"), "production IPC requires Linux")
    def test_mail_socket_uses_kernel_identity_even_with_emulated_root(self):
        left, right = socket.socketpair()
        with left, right:
            uid = mail_probe._peer_uid(left)
        other_uid = 0 if uid else 1000
        with patch.object(mail_probe, "os") as sandbox:
            sandbox.geteuid.return_value = other_uid
            self.login()
            with TestClient(app_for(self.sync, mail_connections=MailConnections(self.path.parent, {}))), \
                    patch("httpx.post") as send:
                state = self.call("mail/connect", id="mailtrap", sender="verify@example.org",
                                  key=secrets.token_hex(16), revision=self.call("mail")["revision"])
                row = next(r for r in state["channels"] if r["id"] == "mailtrap")
                self.assertTrue(row["managed"])
                self.assertFalse(row["active"])
                send.assert_not_called()
            # A different kernel user must fail even if it matches the emulated UID.
            writer = Mock()
            writer.get_extra_info.return_value.getsockopt.return_value = struct.pack("iII", 42, other_uid, 0)
            with self.assertRaises(Problem) as denied:
                mail_probe._check_peer(writer)
            self.assertEqual((denied.exception.status, denied.exception.code), (403, "mail_test_offline"))

    @unittest.skipUnless(sys.platform.startswith("linux"), "production IPC requires Linux")
    def test_private_test_mail_is_direct_rate_limited_and_not_a_challenge(self):
        calls = []

        def limited(_):
            raise Limited

        sources = {
            "resend": Source("verify@example.org", 90, 2700, None, limited),
            "sender": Source("verify@example.org", 20, 200, None, calls.append),
        }
        self.login()
        with TestClient(app_for(self.sync, mail_sender=sources)) as public:
            self.assertEqual(public.post("/api/mail/test", json={}).status_code, 404)
            state = self.call("mail")
            params = dict(id="sender", email="Check+one@example.org", revision=state["revision"])
            self.call("mail/test", 400, **params, subject="not accepted")
            self.call("mail/test", 400, **dict(params, email="a@example.org,b@example.org"))
            self.call("mail/test", 409, **dict(params, revision="0" * 64))
            self.call("mail/test", 409, **dict(params, id="mailtrap"))
            self.assertEqual(self.call("mail/test", **params), {"id": "sender", "accepted": True})
            self.call("mail/test", 429, **params)
            self.assertEqual(calls, ["check+one@example.org"])
            self.now += 65
            self.assertEqual(self.call("mail/test", 429, **dict(params, id="resend"))["error"], "mail_test_limited")
            self.assertEqual(len(calls), 1)
            rows = {r["id"]: r for r in self.call("mail")["channels"]}
            self.assertEqual(rows["sender"]["testsToday"], 1)
            self.assertFalse(rows["sender"]["enabled"])
            self.assertEqual(rows["resend"]["failed"], 1)
            with self.store.transaction() as (db, _):
                for table in ("mail_sends", "mail_codes", "invites"):
                    self.assertIsNone(db.execute("SELECT 1 FROM " + table).fetchone())
                self.assertNotIn("@example.org", str([tuple(r) for r in db.execute("SELECT * FROM mail_delivery")]))

    @unittest.skipUnless(sys.platform.startswith("linux"), "production IPC requires Linux")
    def test_write_only_connection_protected_resend_and_restart(self):
        self.login()
        def service():
            return TestClient(app_for(self.sync, mail_sender=lambda *_: self.fail("unexpected mail"),
                                      mail_connections=MailConnections(self.path.parent, {})))
        with service() as public, patch("httpx.post") as send:
            self.assertEqual(public.post("/api/mail/connect", json={}).status_code, 404)
            request = dict(id="postmark", key=secrets.token_hex(20), sender="verify@example.org",
                           revision=self.call("mail")["revision"])
            self.call("mail/connect", 403, **dict(request, id="unsupported"))
            self.call("mail/connect", 400, **dict(request, key=request["key"] + "\nMORE=value"))
            self.call("mail/connect", 400, **dict(request, id="mailjet"))
            state = self.call("mail/connect", **request)
            self.assertNotIn(request["key"], str(state))
            self.assertNotIn(request["key"].encode(), self.path.read_bytes())
            file = self.path.with_name("verba-mail-postmark.env")
            self.assertEqual(file.stat().st_mode & 0o777, 0o600)
            provider = next(r for r in state["channels"] if r["id"] == "postmark")
            self.assertTrue(provider["managed"] and provider["configured"])
            self.assertFalse(provider["enabled"])
            self.call("mail/connect", 409, **request)
            request.update(revision=state["revision"], key=secrets.token_hex(20))
            state = self.call("mail/connect", **request)
            self.assertNotEqual(request["revision"], state["revision"])
            state = self.call("mail/update", revision=state["revision"], id="postmark", position=2,
                              daily=75, monthly=1500, enabled=True)
            request.update(revision=state["revision"], key=secrets.token_hex(20))
            state = self.call("mail/connect", **request)
            request.update(revision=state["revision"], id="resend", key=secrets.token_hex(20))
            state = self.call("mail/connect", **request)
            self.assertTrue(state["channels"][0]["active"])
            self.assertNotIn(request["key"], str(state))
            send.assert_not_called()
        with service():
            channels = self.call("mail")["channels"]
            self.assertEqual([r["id"] for r in channels if r["active"]], ["resend", "postmark"])
            self.assertEqual((channels[1]["daily"], channels[1]["monthly"]), (75, 1500))
            self.assertNotIn(request["key"], str(channels))

    def test_invite_round_trip_and_statistics(self):
        self.login()
        invite = self.call("invites")["items"][0]
        view = self.call("overview")
        self.assertNotIn(invite["code"], str(view))
        self.assertNotIn(digest(invite["code"]), str(view))
        self.assertEqual(view["invites"], [{"id": invite["id"], "expires": self.now + 3600}])
        grant = self.sync.account("Test_01", secrets.token_hex(16), "Web", invite["code"])
        self.call("invites/revoke", 409, id=invite["id"])
        self.assertIsNone(self.call("overview")["users"][0]["updated"])
        blob = wire()
        self.sync.write(grant["access"], blob, secrets.token_hex(16), None, "*")
        view = self.call("overview", query="TEST")
        self.assertEqual(view["users"], [dict(username="test_01", versions=1, bytes=len(blob), updated=self.now)])
        self.assertEqual((view["bytes"], view["total"], view["versions"]), (len(blob), 1, 1))
        self.assertEqual(view["database"], self.path.stat().st_size)
        self.assertEqual(view["invites"], [])
        for private in [*(v for k, v in grant.items() if k != "username"), blob.decode(), self.setup]:
            if isinstance(private, str):
                self.assertNotIn(private, str(view))
        self.assertEqual(self.call("overview", query="%")["match"], 0)
        self.assertEqual(self.sync.read(grant["access"])[1], blob)

    def test_revoke_expire_and_collision(self):
        self.login()
        old = self.sync.invite(lifetime=1)
        code = self.sync.invite()
        self.now += 1
        key = digest(code)[:16]
        self.call("invites/revoke", 400, id=key[:4])
        self.call("invites/revoke", 409, id=digest(old)[:16])
        self.assertEqual(len(self.call("overview")["invites"]), 1)
        self.call("invites/revoke", id=key)
        self.call("invites/revoke", 409, id=key)
        with self.assertRaises(Problem):
            self.sync.join(code, "phone")
        with self.sync.transaction() as (db, now):
            for suffix in ("a", "b"):
                db.execute("INSERT INTO invites VALUES (?,?)", (key + suffix * 48, now + 10))
        self.call("invites/revoke", 409, id=key)
        self.assertEqual(len(self.call("overview")["invites"]), 2)

    def test_search_and_pagination(self):
        self.login()
        with self.sync.transaction() as (db, _):
            for i in range(21):
                db.execute("INSERT INTO archives(id,recovery) VALUES (?,?)", (str(i), secrets.token_hex(32)))
                db.execute("INSERT INTO accounts(username,archive) VALUES (?,?)", (f"user_{i:02}", str(i)))
        self.assertEqual(len(self.call("overview")["users"]), 20)
        self.assertEqual(self.call("overview", page=2)["users"][0]["username"], "user_20")
        self.assertEqual(self.call("overview", query="USER_1", page=2)["page"], 1)
        self.call("overview", 400, page=-1)

    def test_batch_and_duration(self):
        self.login()
        for count, lifetime in ((1, 900), (5, 86400), (10, 604800)):
            items = self.call("invites", count=count, lifetime=lifetime)["items"]
            self.assertEqual(len(set(i["code"] for i in items)), count)
            self.assertTrue(all(i["expires"] == self.now + lifetime for i in items))
        for count, lifetime in ((True, 900), (101, 900), (10, 0), (0, 3600), (1, 61), (1, 31 * 86400)):
            self.call("invites", 400, count=count, lifetime=lifetime)
        self.assertEqual(len(self.call("overview")["invites"]), 16)

    def test_custom_invite_notes_follow_single_use_codes(self):
        self.login()
        for note in ("x" * 65, "a\nb", 1, None):
            self.call("invites", 400, note=note)
        batch = self.call("invites", count=3, lifetime=17 * 60, note="  四级 · 春季  ")["items"]
        items = self.call("overview")["invites"]
        self.assertEqual(len(items), 3)
        self.assertTrue(all(i["note"] == "四级 · 春季" and i["expires"] == self.now + 1020 for i in items))
        self.sync.account("learner_03", secrets.token_hex(16), "Qt", batch[0]["code"])
        self.call("invites/revoke", id=batch[1]["id"])
        self.assertEqual(len(self.call("overview")["invites"]), 1)
        self.now += 1021
        self.sync.invite()
        with self.sync.transaction(False) as (db, _):
            self.assertEqual(db.execute("SELECT count(*) FROM invite_notes").fetchone()[0], 0)
        self.assertNotIn("note", self.call("overview")["invites"][0])

    def test_setup_and_expiry(self):
        self.call("begin", 409)
        options = self.call("begin", setup=self.setup)
        self.assertTrue(options["register"])
        self.assertEqual(options["options"]["authenticatorSelection"]["userVerification"], "required")
        self.call("login", 401, ticket=options["ticket"], credential={})
        self.assertEqual(self.call("login", 401, ticket=options["ticket"], credential={})["error"], "expired_challenge")
        self.now += 901
        self.call("begin", 401, setup=self.setup)
        self.call("overview", 401)

    def test_rate_limit_and_validation(self):
        for _ in range(6):
            self.call("begin", 401, setup="wrong")
        self.call("begin", 429, setup=self.setup)
        self.assertRaises(Problem, admin_for, self.store, "https://red2blue.xyz", self.encoded)
        missing = self.path.with_name("missing")
        self.assertRaises(FileNotFoundError, AdminStore, missing)
        self.assertFalse(missing.exists())
        missing.touch()
        self.assertRaises(sqlite3.OperationalError, AdminStore, missing)
        self.assertEqual(missing.stat().st_size, 0)
