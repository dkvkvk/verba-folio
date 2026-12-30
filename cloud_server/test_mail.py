import os
import secrets
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

from .api import app_for
from .mail import sender_from_env, test_sources_from_env as build_test_sources
from .store import Store


class MailTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.now = 1730000000
        self.store = Store(Path(tmp.name) / "example.db", clock=lambda: self.now)
        self.sent = []
        self.client = TestClient(app_for(self.store, mail_sender=lambda email, pin: self.sent.append((email, pin))))
        self.addCleanup(self.client.close)
        self.invite = self.store.invite()
        self.email = "Reader+one@Example.org"
        self.user = dict(name="phone", username="学习者", password=secrets.token_hex(12))

    def post(self, data, status=200, path="accounts/register", **kwargs):
        res = self.client.post("/v1/" + path, json=data, **kwargs)
        self.assertEqual(res.status_code, status)
        return res.json()

    def send(self, status=200, email=None, invite=None):
        return self.post(dict(code=invite or self.invite, email=email or self.email), status, "accounts/email-code")

    def register(self, status=200, **overrides):
        return self.post({**self.user, "code": self.invite, "email": self.email,
                          "email_code": self.sent[-1][1], **overrides}, status)

    def test_register_login_reset_delete(self):
        self.assertTrue(self.client.get("/v1/accounts/registration").json()["email_required"])
        self.post(dict(self.user, code=self.invite), 400)
        self.post(dict(name="old", code=self.invite), 400, "pairings")
        self.assertEqual(self.send(), {"ok": True})
        self.assertEqual(self.sent[-1][0], self.email.lower())
        self.assertRegex(self.sent[-1][1], "^[0-9]{6}$")
        self.register(400, email="other@example.org")
        self.register(400, code=self.store.invite())
        account = self.register()
        self.assertNotIn("email", account)
        self.register(400)
        login = dict(self.user, username=self.email.upper())
        for handle in (self.user, login):
            self.assertEqual(self.post(handle, path="accounts/login")["archive"], account["archive"])
        new = self.post(dict(self.user, code=account["recovery"], password=secrets.token_hex(8)))
        self.assertEqual(new["archive"], account["archive"])
        self.post(login, 401, "accounts/login")
        password = secrets.token_hex(8)
        self.post(dict(self.user, code=new["recovery"], password=password))
        bearer = self.post(dict(login, password=password), path="accounts/login")["access"]
        self.post(dict(password=password), path="accounts/delete", headers={"Authorization": "Bearer " + bearer})
        with self.store.transaction(False) as (db, _):
            self.assertIsNone(db.execute("SELECT * FROM account_emails").fetchone())

    def test_expiry_reissue_attempts_revocation_and_duplicate(self):
        self.send(400, email="user@example.org\r\nBcc:another@example.org")
        self.send(400, invite="invite-" + secrets.token_hex(20))
        self.assertEqual(self.sent, [])
        self.send()
        self.send(429)
        self.send(429, email="other@example.org")
        self.send(429, invite=self.store.invite())
        self.now += 301
        self.register(400)
        self.send()
        for _ in range(5):
            self.register(400, email_code=f"{(int(self.sent[-1][1])+1)%1000000:06d}")
        self.register(400)
        self.now += 60
        self.send()
        self.register()
        self.now += 60
        self.invite = self.store.invite()
        self.send()
        self.register(409, username="另一位")
        with self.store.transaction() as (db, _):
            self.assertIsNotNone(db.execute("SELECT 1 FROM invites").fetchone())
            db.execute("DELETE FROM invites")
        self.assertEqual(self.register(400)["error"], "invalid_invite")

    def test_early_failure_and_restart_do_not_drop_policy(self):
        with TestClient(app_for(self.store, mail_sender=lambda *_: 1/0)) as broken:
            self.assertEqual(broken.post("/v1/accounts/email-code",
                json=dict(email=self.email, code=self.invite)).status_code, 503)
        self.send(429)
        self.now += 60
        self.send()
        with TestClient(app_for(self.store)) as restarted:
            self.assertTrue(restarted.get("/v1/accounts/registration").json()["email_required"])
            self.assertEqual(restarted.post("/v1/accounts/register", json=dict(self.user, code=self.invite)).status_code, 400)
            self.assertEqual(restarted.post("/v1/accounts/register", json=dict(
                self.user, code=self.invite, email=self.email, email_code=self.sent[-1][1])).status_code, 400)
        self.register()

    def test_rolling_send_budget_and_reissue(self):
        with patch("cloud_server.mail.secrets.randbelow", side_effect=[1234, 9876]):
            self.send()
            self.now += 60
            self.send()
        self.register(400, email_code="001234")
        self.assertEqual(self.sent[-1][1], "009876")
        with self.store.transaction() as (db, now):
            db.executemany("INSERT INTO mail_sends VALUES(?,?,?)", [(now, "other", "other")] * 88)
        self.now += 60
        self.send(429)
        self.register()
        self.assertEqual(len(self.sent), 2)
        self.now += 86400
        self.invite = self.store.invite()
        with self.store.transaction() as (db, now):
            db.executemany("INSERT INTO mail_sends VALUES(?,?,?)", [(now - 86401, "other", "other")] * 2610)
        self.send(429)
        self.assertEqual(len(self.sent), 2)

    def test_provider_probes_without_real_mail(self):
        config = {key: secrets.token_hex(20) for key in ("VERBA_RESEND_API_KEY", "VERBA_SENDER_API_KEY",
                  "VERBA_MAILTRAP_API_TOKEN", "VERBA_POSTMARK_SERVER_TOKEN", "VERBA_MAILJET_API_KEY",
                  "VERBA_MAILJET_SECRET_KEY", "VERBA_ELASTIC_API_KEY")}
        for prefix in ["MAIL", "POSTMARK", "MAILJET", "ELASTIC"]:
            config["VERBA_" + prefix + "_FROM"] = "verify@example.org"
        routes = sender_from_env(config)
        extra = build_test_sources(config)
        self.assertEqual(set(routes), {"resend", "sender", "mailtrap"})
        self.assertEqual(set(extra), {"postmark", "mailjet", "elastic"})
        self.assertTrue(all(source.deliver is None for source in extra.values()))
        with patch("httpx.post") as post:
            for name, source in (routes | extra).items():
                post.return_value = httpx.Response(200, json={
                    "resend": {"id": "ok"}, "postmark": {"ErrorCode": 0, "MessageID": "ok"},
                    "sender": {"success": True}, "mailtrap": {"success": True},
                    "mailjet": {"Messages": [{"Status": "success"}]},
                    "elastic": {"blockers": [], "data": {"TransactionId": "ok"}}
                }[name])
                source.probe(self.email)
                text = str(post.call_args.kwargs["json"])
                self.assertIn(self.email, text)
                self.assertIn("测试邮件", text)
                self.assertNotIn("注册验证码是", text)
                self.assertFalse(post.call_args.kwargs["follow_redirects"])
            self.assertEqual(post.call_count, 6)

    def test_resend_transport_is_isolated(self):
        with patch.dict(os.environ, {"VERBA_MAIL_FROM":"verify@mail.example.org",
                                     "VERBA_RESEND_API_KEY":secrets.token_hex(16)}), patch("httpx.post") as send:
            send.return_value = httpx.Response(200)
            sender_from_env()["resend"].deliver(self.email, "012345")
            self.assertEqual(send.call_args.args[0], "https://api.resend.com/emails")
            payload = send.call_args.kwargs["json"]
            self.assertEqual(payload["to"], [self.email])
            self.assertNotIn(self.invite, str(payload))
            self.assertIn("012345", payload["text"])
