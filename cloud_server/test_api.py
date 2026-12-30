import base64
import json
import secrets
import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from .api import LIMIT, app_for
from .store import ACCESS_TTL, HISTORY, PAIR_TTL, Problem, Store

ORIGIN = "http://127.0.0.1:8765"


def wire(size=0):
    data = dict(format="verba-folio-encrypted-1", version=1, cipher="AES-256-GCM",
                kdf="PBKDF2-SHA256", iterations=210000, salt=base64.b64encode(secrets.token_bytes(16)).decode(),
                iv=base64.b64encode(secrets.token_bytes(12)).decode(), ciphertext="")
    encode = lambda: json.dumps(data, separators=(",", ":")).encode()
    n = ((size - len(encode())) // 4 * 3) if size else 100
    data["ciphertext"] = base64.b64encode(secrets.token_bytes(n)).decode()
    return encode().ljust(size)


def auth(device):
    return {"Authorization": "Bearer " + device["access"]}


class Contracts(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.now = 1700000000
        # Keep requests within one fixed rate-limit window, even on slow runners.
        # Patch the API's reference only so asyncio still uses its real clock.
        self.limiter_clock = self.enterContext(patch("cloud_server.api.time")).monotonic
        self.limiter_clock.return_value = 59
        self.path = Path(tmp.name) / "test.sqlite"
        self.store = Store(self.path, clock=lambda: self.now)
        self.client = self.enterContext(TestClient(app_for(self.store, [ORIGIN])))
        self.account = self.join()

    def join(self, code=None):
        response = self.client.post("/v1/pairings", json=dict(name="study", code=code or self.store.invite()))
        self.assertEqual(response.status_code, 200)
        return response.json()

    def put(self, raw, tag=None, nonce=None, device=None, key_id=None):
        headers = {**auth(device or self.account), "Content-Type": "application/json",
                   "Idempotency-Key": nonce or secrets.token_hex(16)}
        headers.update({"If-Match": tag} if tag else {"If-None-Match": "*"})
        if key_id is not None:
            headers["X-Verba-Key-Id"] = key_id
        return self.client.put("/v1/archive", headers=headers, content=raw)

    def get(self, path="archive", device=None, **headers):
        return self.client.get("/v1/" + path, headers={**auth(device or self.account), **headers})

    def test_managed_key_is_bound_to_one_account_and_survives_reset_restart_restore(self):
        user = dict(username="轻松同步", password=secrets.token_hex(12), name="test")
        first = self.store.account(user["username"], user["password"], "test", self.store.invite())
        self.assertEqual(first["sync_mode"], "account")
        self.assertEqual(self.client.get("/v1/archive/key").status_code, 401)
        self.assertEqual(self.get("archive/key").status_code, 409)
        key = self.get("archive/key", first)
        self.assertEqual(key.headers["cache-control"], "no-store")
        managed = key.json()
        self.assertEqual(managed["archive"], first["archive"])
        self.assertEqual(self.get(device=first).status_code, 204)
        other = self.store.account("another", user["password"], "test", self.store.invite())
        self.assertNotEqual(self.get("archive/key", other).json()["key"], managed["key"])
        self.assertEqual(self.put(wire(), device=other, key_id=managed["key_id"]).status_code, 409)
        raw = wire()
        save = self.put(raw, device=first, key_id=managed["key_id"])
        self.assertEqual(save.status_code, 200)
        self.assertEqual(self.put(wire(), save.headers["etag"], device=first).status_code, 409)
        self.assertEqual(self.get(device=first).content, raw)
        self.assertNotIn(managed["key"].encode(), self.path.read_bytes())
        fresh = Store(self.path, clock=lambda: self.now)
        second = fresh.account(user["username"], "new-password", "phone", first["recovery"])
        self.assertEqual(self.get("archive/key", first).status_code, 401)
        self.assertEqual(self.get("archive/key", second).json(), managed)
        snap, dest = self.path.with_name("backup.sqlite"), self.path.with_name("restored.sqlite")
        fresh.backup(snap)
        self.assertNotIn(fresh.key_file.read_bytes(), snap.read_bytes())
        with self.assertRaises(Problem):
            Store.restore(snap, dest)
        self.assertFalse(dest.exists())
        dest.with_name(dest.name + ".sync-key").write_bytes(fresh.key_file.read_bytes())
        restored = Store.restore(snap, dest)
        recovered = restored.account(user["username"], "restored", "test", restored.recovery(first["archive"]))
        self.assertEqual(restored.sync_key(recovered["access"]), managed)
        fresh.key_file.write_bytes(secrets.token_bytes(32))
        self.assertEqual(self.get("archive/key", second).status_code, 503)
        self.assertEqual(self.get("archive/key", other).status_code, 503)
        fresh.key_file.unlink()
        self.assertEqual(self.get("archive/key", second).status_code, 503)
        self.assertEqual(self.get("archive/key", other).status_code, 503)
        self.assertFalse(fresh.key_file.exists())
        fresh.delete_account(second["access"], "new-password")
        with fresh.transaction(False) as (db, _):
            self.assertFalse(db.execute("SELECT * FROM account_sync").fetchall())

    def test_first_legacy_write_pins_mode_even_after_a_managed_preview(self):
        device = self.store.account("existing", "secret", "test", self.store.invite())
        preview = self.get("archive/key", device).json()
        raw = wire()
        saved = self.put(raw, device=device)
        self.assertEqual(saved.status_code, 200)
        legacy = self.store.account("existing", "secret", "test")
        self.assertEqual(legacy["sync_mode"], "passphrase")
        self.assertEqual(self.get("archive/key", device).status_code, 409)
        self.assertEqual(self.put(wire(), saved.headers["etag"], device=device, key_id=preview["key_id"]).status_code, 409)
        self.assertEqual(self.get(device=legacy).content, raw)

    def test_accounts_share_archives_rotate_sessions_and_preserve_invitations(self):
        password = secrets.token_urlsafe(32)
        user = dict(username="自习室_A", password=password, name="desktop")
        invite = self.store.invite()
        def register(key, **values):
            return self.client.post("/v1/accounts/register", json={**user, **values, "code": key})
        def login(**values):
            return self.client.post("/v1/accounts/login", json={**user, "name": "mobile", **values})
        self.assertEqual(register(invite, password="short").status_code, 400)
        self.assertEqual(register(None).status_code, 400)
        first = register(invite).json()
        self.assertEqual(register(invite).status_code, 401)
        other_invite = self.store.invite()
        self.assertEqual(register(other_invite).status_code, 409)
        other = register(other_invite, username="separate").json()
        wrong = login(password=secrets.token_hex(16))
        self.assertEqual(wrong.status_code, 401)
        self.assertEqual(wrong.json(), login(username="missing").json())
        phone = login(username="自习室_a").json()
        self.assertEqual(phone["archive"], first["archive"])
        self.assertNotEqual(phone["device"], first["device"])
        self.assertNotIn("recovery", phone)
        body = wire()
        self.assertEqual(self.put(body, device=phone).status_code, 200)
        self.assertEqual(self.get(device=first).content, body)
        self.assertEqual(self.get(device=other).status_code, 204)
        new = secrets.token_urlsafe(22)
        self.assertEqual(register(first["recovery"], username="separate", password=new).status_code, 409)
        self.assertEqual(self.get(device=phone).status_code, 200)
        reset = register(first["recovery"], password=new).json()
        self.assertEqual(self.get(device=phone).status_code, 401)
        self.assertEqual(login().status_code, 401)
        self.assertEqual(self.get(device=login(password=new).json()).content, body)
        self.assertEqual(self.get(device=reset).content, body)
        self.assertNotIn(password.encode(), self.path.read_bytes())
        self.assertNotIn(new.encode(), self.path.read_bytes())
        self.assertIn(b"argon2id", self.path.read_bytes())
        self.assertEqual(login().status_code, 401)
        self.assertEqual(login().status_code, 429)
        self.limiter_clock.return_value = 60
        self.assertEqual(login(password=new).status_code, 200)

    def test_six_characters_for_signup_and_reset(self):
        values = dict(username="six_chars", name="web", code=self.store.invite())
        def register(password):
            return self.client.post("/v1/accounts/register", json={**values, "password": password})
        for bad in ("a1234", "       ", "x"*129):
            self.assertEqual(register(bad).json()["error"], "password_length")
        values["code"] = register("a12345").json()["recovery"]
        self.assertEqual(register("12345").status_code, 400)
        self.assertEqual(register("一二三四五六").status_code, 200)
        values.pop("code")
        self.assertEqual(self.client.post("/v1/accounts/login", json={**values, "password": "一二三四五六"}).status_code, 200)

    def test_delete_requires_current_password_and_removes_only_own_archive(self):
        user = dict(username="reader", password=secrets.token_urlsafe(24), name="desktop")
        register = self.client.post("/v1/accounts/register", json={**user, "code": self.store.invite()}).json()
        phone = self.client.post("/v1/accounts/login", json=user).json()
        self.put(wire(), device=phone)
        self.store.pair(phone["access"])
        before = wire()
        self.put(before)
        path = "/v1/accounts/delete"
        data = {"password": user["password"]}
        self.assertEqual(self.client.post(path, json=data).status_code, 401)
        self.assertEqual(self.client.post(path, headers=auth(phone), json={**data, "archive": self.account["archive"]}).status_code, 400)
        self.assertEqual(self.client.post(path, headers=auth(phone), json={"password": "wrong"}).status_code, 400)
        self.assertEqual(self.get(device=register).status_code, 200)
        self.assertEqual(self.client.post(path, headers=auth(phone), json=data).json(), {"ok": True})
        self.assertEqual(self.get().content, before)
        self.assertEqual(self.get(device=register).status_code, 401)
        self.assertEqual(self.client.post("/v1/session/refresh", json={"refresh": phone["refresh"]}).status_code, 401)
        self.assertEqual(self.client.post("/v1/accounts/login", json=user).status_code, 401)
        self.assertEqual(self.client.post("/v1/accounts/register", json={**user, "code": register["recovery"]}).status_code, 401)
        with self.store.transaction(write=False) as (db, _):
            for table in ("accounts", "versions", "devices", "events", "receipts"):
                self.assertIsNone(db.execute(f"SELECT 1 FROM {table} WHERE archive=?", (phone["archive"],)).fetchone())
            self.assertIsNone(db.execute("SELECT 1 FROM pairings WHERE issuer=?", (phone["device"],)).fetchone())
            self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])

    def test_default_capacity_allows_more_than_five_registered_accounts(self):
        for i in range(7):
            data = dict(username=f"reader_{i}", password=secrets.token_urlsafe(24),
                        code=self.store.invite(), name="Web")
            r = self.client.post("/v1/accounts/register", json=data)
            self.assertEqual(r.status_code, 200)
            self.assertEqual(self.get(device=r.json()).status_code, 204)
        self.assertEqual(len(self.store.stats()["archives"]), 8)

    def test_lost_browser_cookie_response_can_only_retry_the_same_request(self):
        path = "/v1/session/browser"
        headers = {"Origin": ORIGIN, "X-Verba-Web": "1", "Idempotency-Key": secrets.token_hex(16)}
        with TestClient(app_for(self.store, [ORIGIN]), base_url="http://127.0.0.1:8787") as api:
            first = api.post(path, json={"refresh": self.account["refresh"]}, headers=headers).json()
            old_cookie = dict(api.cookies)
            def repeat(h=headers, data=None):
                api.cookies.clear()
                api.cookies.update(old_cookie)
                return api.post(path, json=data or {}, headers=h)
            lost = repeat()
            self.assertEqual(lost.status_code, 200)
            self.assertEqual(repeat({**headers, "Idempotency-Key": secrets.token_hex(16)}).status_code, 401)
            self.assertEqual(repeat(data={"device": "f"*32}).status_code, 401)
            with self.assertRaises(Problem):
                self.store.refresh(next(iter(old_cookie.values())))
            retry = repeat(data={"device": first["device"]})
            self.assertEqual(retry.status_code, 200)
            self.assertEqual(self.get(device=lost.json()).status_code, 401)
            self.assertEqual(self.get(device=retry.json()).status_code, 204)
            self.assertEqual(repeat().status_code, 401)

    def test_revoke_discards_browser_retry(self):
        nonce = secrets.token_hex(16)
        old = self.account["refresh"]
        rotated = self.store.refresh(old, browser_retry=nonce)
        self.store.revoke(rotated["access"])
        with self.assertRaises(Problem):
            self.store.refresh(old, browser_retry=nonce)

    def test_browser_session_is_origin_bound_rotates_and_clears_on_logout(self):
        api = self.enterContext(TestClient(app_for(self.store, [ORIGIN]), base_url="http://127.0.0.1:8787"))
        path = "/v1/session/browser"
        headers = {"Origin": ORIGIN, "X-Verba-Web": "1"}
        body = {"refresh": self.account["refresh"]}
        self.assertEqual(api.post(path, json=body).status_code, 403)
        self.assertEqual(api.post(path, json=body, headers={"Origin": ORIGIN}).status_code, 403)
        first = api.post(path, json=body, headers=headers)
        self.assertEqual(first.status_code, 200)
        self.assertNotIn("refresh", first.json())
        self.assertIn("HttpOnly", first.headers["set-cookie"])
        self.assertIn("samesite=strict", first.headers["set-cookie"].lower())
        self.assertEqual(api.post(path, json=body, headers=headers).status_code, 401)
        self.assertEqual(api.get("/v1/archive").status_code, 401)
        self.assertEqual(api.post(path, json={}, headers={**headers, "Origin": "https://other.invalid"}).status_code, 403)
        rotated = api.post(path, json={}, headers=headers).json()
        self.assertNotEqual(rotated["access"], first.json()["access"])
        logout = api.delete("/v1/session", headers={**headers, **auth(rotated)})
        self.assertEqual(logout.status_code, 200)
        self.assertIn("Max-Age=0", logout.headers["set-cookie"])
        self.assertEqual(api.post(path, json={}, headers=headers).status_code, 401)

    def test_stale_browser_tab_cannot_rotate_new_account_cookie(self):
        site = "https://learn.example.test"
        api = self.enterContext(TestClient(app_for(self.store, [site]), base_url="https://sync.example.test"))
        headers = {"Origin": site, "X-Verba-Web": "1"}
        path = "/v1/session/browser"
        def refresh(**body):
            return api.post(path, json=body, headers=headers)
        first = refresh(refresh=self.account["refresh"])
        self.assertTrue(first.headers["set-cookie"].startswith("__Host-verba-"))
        self.assertIn("Secure", first.headers["set-cookie"])
        second = refresh(refresh=self.join()["refresh"]).json()
        self.assertNotEqual(first.json()["archive"], second["archive"])
        rejected = refresh(device=first.json()["device"])
        self.assertEqual(rejected.status_code, 401)
        self.assertNotIn("set-cookie", rejected.headers)
        self.assertEqual(self.get(device=second).status_code, 204)
        self.assertEqual(refresh(device=second["device"]).json()["archive"], second["archive"])

    def pair(self):
        first = auth(self.account)
        code = self.client.post("/v1/pairings", headers=first, json={}).json()["code"]
        claimed = self.client.post("/v1/pairings/claim", json=dict(code=code, name="我的手机"))
        self.assertEqual(claimed.status_code, 200)
        self.assertEqual(self.client.post("/v1/pairings/claim", json=dict(code=code, name="two")).status_code, 401)
        pending = self.get("devices").json()["pending"][0]
        self.assertEqual(pending["name"], "我的手机")
        done = {"ticket": claimed.json()["ticket"]}
        self.assertEqual(self.client.post("/v1/pairings/complete", json=done).status_code, 409)
        approval = {"id": pending["id"]}
        self.assertEqual(self.client.post("/v1/pairings/approve", json=approval,
                                          headers=auth(self.join())).status_code, 409)
        self.assertEqual(self.client.post("/v1/pairings/approve", json=approval, headers=first).status_code, 200)
        response = self.client.post("/v1/pairings/complete", json=done)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.client.post("/v1/pairings/complete", json=done).status_code, 401)
        return response.json()

    def test_grants_recovery_and_expiry(self):
        invite = self.store.invite()
        owner = self.join(invite)
        for value in (invite, self.account["recovery"] + "x"):
            self.assertEqual(self.client.post("/v1/pairings", json=dict(code=value, name="new")).status_code, 401)
        code = self.client.post("/v1/pairings", headers=auth(self.account), json={}).json()["code"]
        self.now += PAIR_TTL + 1
        self.assertEqual(self.client.post("/v1/pairings/claim", json=dict(name="late", code=code)).status_code, 401)
        recovery = owner["recovery"]
        new = self.join(recovery)
        self.assertEqual(new["archive"], owner["archive"])
        self.assertEqual(self.get(device=owner).status_code, 401)
        self.assertEqual(self.client.post("/v1/pairings", json=dict(code=recovery, name="again")).status_code, 401)
        self.now += ACCESS_TTL
        self.assertEqual(self.get(device=new).status_code, 401)
        data = {"refresh": new["refresh"]}
        rotated = self.client.post("/v1/session/refresh", json=data).json()
        self.assertNotEqual(rotated["refresh"], new["refresh"])
        self.assertEqual(self.client.post("/v1/session/refresh", json=data).status_code, 401)
        self.assertEqual(self.get(device=rotated).status_code, 204)
        self.assertEqual(self.client.delete("/v1/session", headers=auth(rotated)).status_code, 200)
        self.assertEqual(self.get(device=rotated).status_code, 401)

    def test_pair_revoke_and_isolation(self):
        other = self.pair()
        self.assertEqual(self.account["archive"], other["archive"])
        payload = wire()
        self.assertEqual(self.put(payload, device=other).status_code, 200)
        self.assertEqual(self.get().content, payload)
        foreign = self.join()
        self.assertEqual(self.get(device=foreign).status_code, 204)
        self.assertEqual(self.get("versions/1", device=foreign).status_code, 404)
        url = "/v1/devices/" + other["device"]
        self.assertEqual(self.client.delete(url, headers=auth(foreign)).status_code, 404)
        self.assertEqual(self.client.delete(url, headers=auth(self.account)).status_code, 200)
        self.assertEqual(self.get(device=other).status_code, 401)
        self.assertEqual(self.client.post("/v1/session/refresh", json={"refresh": other["refresh"]}).status_code, 401)

    def test_conditions_lost_response_and_concurrent_writes(self):
        empty = self.get()
        self.assertEqual((empty.status_code, empty.headers["X-Archive-State"]), (204, "empty"))
        raw = wire()
        bad = {**auth(self.account), "Content-Type": "application/json", "Idempotency-Key": "a" * 16}
        self.assertEqual(self.client.put("/v1/archive", headers=bad, content=raw).status_code, 428)
        first = self.put(raw, nonce="lost_response_id_1")
        tag = first.headers["ETag"]
        self.assertEqual(self.get(**{"If-None-Match": tag}).status_code, 304)
        self.assertEqual(self.put(wire()).status_code, 412)
        self.assertEqual(self.put(wire(), "W/" + tag).status_code, 412)
        other = self.pair()
        with ThreadPoolExecutor(2) as pool:
            responses = list(pool.map(lambda x: self.put(wire(), tag, device=x), [self.account, other]))
        self.assertEqual(sorted(x.status_code for x in responses), [200, 412])
        self.assertEqual(self.put(raw, nonce="lost_response_id_1").headers["ETag"], tag)
        self.assertEqual(self.put(wire(), nonce="lost_response_id_1").status_code, 409)
        self.assertEqual([v["version"] for v in self.get("versions").json()["versions"]], [2, 1])
        self.assertEqual(self.get("versions/1").content, raw)

    def test_opaque_only_and_size(self):
        obj = json.loads(wire())
        for bad in (b"{}", b"not-json", b'{"format":"verba-folio-sync-1"}', b'{"x":1,"x":2}',
                    json.dumps({**obj, "passphrase": "do-not-store"}).encode(),
                    json.dumps({**obj, "ciphertext": "AAAA"}).encode(),
                    json.dumps({**obj, "salt": "A="}).encode(),
                    json.dumps({**obj, "version": True}).encode()):
            self.assertIn(self.put(bad).status_code, (400, 422))
        self.assertEqual(self.get().status_code, 204)
        self.assertNotIn(b"do-not-store", self.path.read_bytes())
        for value in ("access", "refresh", "recovery"):
            self.assertNotIn(self.account[value].encode(), self.path.read_bytes())
        tag = None
        for size in (1024**2, LIMIT):
            raw = wire(size)
            saved = self.put(raw, tag)
            self.assertEqual(saved.status_code, 200)
            tag = saved.headers["ETag"]
            self.assertEqual(self.get().content, raw)
        self.assertEqual(self.put(wire(LIMIT + 1), tag).status_code, 413)
        self.assertEqual(self.put(iter([raw, b" "]), tag).status_code, 413)
        self.assertEqual(self.get().headers["ETag"], tag)

    def test_history_retention_restart_backup_and_disaster_restore(self):
        tag = None
        for _ in range(HISTORY + 3):
            payload = wire()
            tag = self.put(payload, tag).headers["ETag"]
        self.assertEqual(self.get("versions/1").status_code, 404)
        self.assertEqual(len(self.get("versions").json()["versions"]), HISTORY)
        self.assertEqual(self.get("versions?before=7&limit=1").json()["versions"][0]["version"], 6)
        for _ in range(2):
            store = Store(self.path, clock=lambda: self.now)
            self.assertEqual(store.read(self.account["access"]), (tag, payload))
        dest = self.path.with_name("backup.sqlite")
        store.backup(dest)
        with self.assertRaises(Problem):
            Store.restore(dest, self.path)
        restored = Store.restore(dest, self.path.with_name("restored.sqlite"))
        with self.assertRaises(Problem):
            restored.read(self.account["access"])
        with self.assertRaises(Problem):
            restored.join(self.account["recovery"], "old")
        session = restored.join(restored.recovery(self.account["archive"]), "new")
        new_tag, body = restored.read(session["access"])
        self.assertNotEqual(new_tag, tag)
        self.assertEqual(body, payload)
        self.assertEqual(self.get().content, payload)

    def test_atomic_storage_failure(self):
        first = self.put(wire()).headers["ETag"]
        with closing(sqlite3.connect(self.path)) as db:
            db.execute("CREATE TRIGGER failed BEFORE INSERT ON receipts BEGIN SELECT RAISE(ABORT,'full'); END")
        self.assertEqual(self.put(wire(), first).status_code, 503)
        self.assertEqual(self.get().headers["ETag"], first)
        self.assertEqual(len(self.get("versions").json()["versions"]), 1)

    def test_cors_throttle_and_capacity(self):
        bad = self.get(Origin=ORIGIN + ".example")
        self.assertEqual(bad.status_code, 403)
        self.assertNotIn("access-control-allow-origin", bad.headers)
        ok = self.get(Origin=ORIGIN)
        self.assertEqual(ok.headers["cache-control"], "no-store")
        self.assertIn("ETag", ok.headers["access-control-expose-headers"])
        preflight = self.client.options("/v1/archive", headers={"Origin": ORIGIN, "Access-Control-Request-Method": "PUT",
            "Access-Control-Request-Headers": "authorization,if-match,idempotency-key,content-type"})
        self.assertEqual(preflight.headers["access-control-allow-origin"], ORIGIN)
        self.assertEqual(self.client.get("/v1/archive").status_code, 401)
        with TestClient(app_for(self.store, auth_rate=1)) as c:
            c.post("/v1/pairings", json={})
            self.assertEqual(c.post("/v1/pairings", json={}).headers["retry-after"], "60")
        self.store.capacity = 1
        self.assertEqual(self.client.post("/v1/pairings", json=dict(name="x", code=self.store.invite())).status_code, 409)
        self.assertEqual(self.client.get("/health").json(), {"ok": True})
        self.assertEqual(self.client.get("/docs").status_code, 404)


if __name__ == "__main__":
    unittest.main()
