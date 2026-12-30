import secrets
import sqlite3
import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

from unittest.mock import patch

from .admin import TTL, AdminStore, admin_for, initialize
from .api import app_for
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

    def test_isolated_host_and_session(self):
        res = self.client.get("/")
        self.assertIn("管理台", res.text)
        self.assertIn("frame-ancestors 'none'", res.headers["content-security-policy"])
        self.assertEqual(res.headers["cache-control"], "no-store")
        with TestClient(app_for(self.sync)) as public:
            self.assertEqual(public.post("/api/invites", json={}).status_code, 404)
        for endpoint in ["overview", "invites", "invites/revoke"]:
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
        for count, lifetime in ((True, 900), (50, 900), (10, 0), (0, 3600)):
            self.call("invites", 400, count=count, lifetime=lifetime)
        self.assertEqual(len(self.call("overview")["invites"]), 16)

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
