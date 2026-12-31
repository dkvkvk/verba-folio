import os
import secrets
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

from .api import app_for
from .mail import sender_from_env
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
        self.assertEqual(set(routes), {"resend", "sender", "mailtrap", "postmark", "mailjet", "elastic"})
        self.assertTrue(all(callable(source.deliver) for source in routes.values()))
        with patch("httpx.post") as post:
            for name, source in routes.items():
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

    def test_test_mail_failure_classifications_and_code_failover(self):
        from .admin import AdminStore, admin_for, initialize
        from .store import Problem, digest

        config = {
            "VERBA_MAIL_FROM": "verify@mail.red2blue.xyz",
            "VERBA_RESEND_API_KEY": secrets.token_hex(20),
            "VERBA_SENDER_API_KEY": secrets.token_hex(20),
            "VERBA_MAILTRAP_API_TOKEN": secrets.token_hex(20),
            "VERBA_POSTMARK_SERVER_TOKEN": secrets.token_hex(20),
            "VERBA_POSTMARK_FROM": "verify@notify.red2blue.xyz",
            "VERBA_MAILJET_API_KEY": secrets.token_hex(20),
            "VERBA_MAILJET_SECRET_KEY": secrets.token_hex(20),
            "VERBA_MAILJET_FROM": "verify@notify.red2blue.xyz",
            "VERBA_ELASTIC_API_KEY": secrets.token_hex(20),
            "VERBA_ELASTIC_FROM": "verify@notify.red2blue.xyz",
        }
        routes = sender_from_env(config)
        cases = [
            ("mailjet", httpx.Response(401, json={"ErrorCode": "mj-0001",
                "ErrorMessage": "Your account has been temporarily blocked."}), "mail_test_blocked"),
            ("mailjet", httpx.Response(200, json={"Messages": [{"Status": "error",
                "Errors": [{"ErrorCode": "send-0008", "ErrorMessage": "Sender address is not validated"}]}]}),
             "mail_test_sender"),
            ("mailjet", httpx.Response(401, json={"ErrorMessage": "API key authentication failure"}),
             "mail_test_auth"),
            ("postmark", httpx.Response(422, json={"ErrorCode": 412, "Message": "Account pending approval"}),
             "mail_test_blocked"),
            ("postmark", httpx.Response(422, json={"ErrorCode": 400, "Message": "Sender Signature not found"}),
             "mail_test_sender"),
            ("elastic", httpx.Response(200, json={"blockers": ["Account under review"], "data": {}}),
             "mail_test_blocked"),
            ("sender", httpx.Response(200, json={"success": False, "message": "Invalid recipient"}),
             "mail_test_rejected"),
        ]
        for prov, fake_resp, expected_code in cases:
            with patch("httpx.post", return_value=fake_resp):
                with self.assertRaises(Problem) as ctx:
                    routes[prov].probe(self.email)
                self.assertEqual(ctx.exception.code, expected_code, prov)

        # Registration email-code failover on explicit pre-delivery rejection, but never on ReadTimeout
        setup = secrets.token_urlsafe(24)
        key_file = self.store.path.with_name("admin-passkey-diag.json")
        initialize(key_file, digest(setup), self.now)
        key_file.chmod(0o600)
        admin_origin = "https://admin.example.invalid"
        with TestClient(app_for(self.store, mail_sender=routes)) as api, \
                TestClient(admin_for(AdminStore(self.store.path, lambda: self.now), admin_origin, key_file,
                                     clock=lambda: self.now),
                           base_url=admin_origin, headers={"Origin": admin_origin}) as admin:
            with patch("cloud_server.admin.Passkeys.finish"):
                admin.post("/api/login", json={"ticket": "fixture", "credential": {}})
            st = admin.post("/api/mail", json={}).json()
            for idx, prov in enumerate(("mailjet", "sender"), 1):
                st = admin.post("/api/mail/update", json={
                    "id": prov, "position": idx, "enabled": True,
                    "daily": 50, "monthly": 500, "revision": st["revision"]
                }).json()
            # 1) Mailjet explicitly rejects (401 blocked) -> automatically fails over to Sender (200)!
            with patch("httpx.post") as post:
                post.side_effect = [
                    httpx.Response(401, json={"ErrorCode": "mj-0001", "ErrorMessage": "temporarily blocked"}),
                    httpx.Response(200, json={"success": True}),
                ]
                res = api.post("/v1/accounts/email-code", json={"code": self.invite, "email": self.email})
                self.assertEqual(res.status_code, 200)
                self.assertEqual(post.call_count, 2)
            # 2) Ambiguous ReadTimeout must NOT retry a second provider (prevents double-sending PINs)
            self.now += 65
            inv2 = self.store.invite()
            with patch("httpx.post", side_effect=httpx.ReadTimeout("timed out")) as post:
                res2 = api.post("/v1/accounts/email-code", json={"code": inv2, "email": "two@example.org"})
                self.assertEqual(res2.status_code, 503)
                self.assertEqual(post.call_count, 1)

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

    def test_internal_mail_send_auth_failover_attachments_and_split_stats(self):
        import base64
        from .admin import AdminStore, admin_for, initialize
        from .store import digest

        shared_key = secrets.token_urlsafe(32)
        config = {
            "VERBA_MAIL_FROM": "verify@mail.red2blue.xyz",
            "VERBA_RESEND_API_KEY": secrets.token_hex(20),
            "VERBA_SENDER_API_KEY": secrets.token_hex(20),
            "VERBA_MAILTRAP_API_TOKEN": secrets.token_hex(20),
            "VERBA_POSTMARK_SERVER_TOKEN": secrets.token_hex(20),
            "VERBA_POSTMARK_FROM": "noreply@red2blue.xyz",
            "VERBA_MAILJET_API_KEY": secrets.token_hex(20),
            "VERBA_MAILJET_SECRET_KEY": secrets.token_hex(20),
            "VERBA_MAILJET_FROM": "verify@notify.red2blue.xyz",
            "VERBA_ELASTIC_API_KEY": secrets.token_hex(20),
            "VERBA_ELASTIC_FROM": "noreply@red2blue.xyz",
        }
        routes = sender_from_env(config)
        # Disabled when no internal key is configured.
        with TestClient(app_for(self.store, mail_sender=routes)) as disabled:
            res = disabled.post("/v1/internal/mail-send", json={"from": "admin@red2blue.xyz",
                                                                "to": ["ext@example.org"],
                                                                "subject": "Hi", "text": "Body"})
            self.assertEqual((res.status_code, res.json()["error"]), (503, "internal_mail_disabled"))

        setup = secrets.token_urlsafe(24)
        key_file = self.store.path.with_name("admin-passkey.json")
        initialize(key_file, digest(setup), self.now)
        key_file.chmod(0o600)
        admin_origin = "https://admin.example.invalid"

        with TestClient(app_for(self.store, mail_sender=routes, internal_mail_key=shared_key)) as api, \
                TestClient(admin_for(AdminStore(self.store.path, lambda: self.now), admin_origin, key_file,
                                     clock=lambda: self.now),
                           base_url=admin_origin, headers={"Origin": admin_origin}) as admin:
            with patch("cloud_server.admin.Passkeys.finish"):
                admin.post("/api/login", json={"ticket": "fixture", "credential": {}})

            # Enable postmark (1), sender (2), mailtrap (3), resend (4), mailjet (5), elastic (6)
            state = admin.post("/api/mail", json={}).json()
            order = ["postmark", "sender", "mailtrap", "resend", "mailjet", "elastic"]
            for idx, prov in enumerate(order, 1):
                state = admin.post("/api/mail/update", json={
                    "id": prov, "position": idx, "enabled": True,
                    "daily": 100, "monthly": 1000, "revision": state["revision"]
                }).json()

            msg = {
                "from": "Admin <admin@red2blue.xyz>",
                "to": ["external@example.org"],
                "subject": "Greetings",
                "html": "<p>Hello</p>",
                "text": "Hello",
            }
            # Missing or wrong shared key must be rejected with 401.
            for bad_headers in ({}, {"X-Verba-Mail-Key": "wrong-secret"}, {"X-Verba-Mail-Key": shared_key + "x"}):
                denied = api.post("/v1/internal/mail-send", json=msg, headers=bad_headers)
                self.assertEqual((denied.status_code, denied.json()["error"]), (401, "invalid_mail_key"))

            good_headers = {"X-Verba-Mail-Key": shared_key}
            # 1) Single recipient without attachment: postmark is pending review (422), automatically falls back to sender!
            with patch("httpx.post") as post:
                post.side_effect = [
                    httpx.Response(422, json={"ErrorCode": 412, "Message": "Pending approval"}),
                    httpx.Response(200, json={"success": True, "id": "snd-001"}),
                ]
                res = api.post("/v1/internal/mail-send", json=msg, headers=good_headers)
                self.assertEqual(res.status_code, 200, res.text)
                self.assertEqual(res.json(), {"ok": True, "provider": "sender", "channel": "Sender", "id": "snd-001"})
                self.assertEqual(post.call_count, 2)
                # Sender uses verified root domain red2blue.xyz directly.
                sender_payload = post.call_args_list[1].kwargs["json"]
                self.assertEqual(sender_payload["from"], {"email": "admin@red2blue.xyz", "name": "Admin"})

            # 2) Rich mail with CC, BCC, reply headers, and base64 attachment:
            # postmark (429 limited), sender (skipped automatically for attachments/cc/bcc!), mailtrap succeeds!
            att_b64 = base64.b64encode(b"PDF-DATA").decode("ascii")
            rich_msg = {
                "from": "Admin <admin@red2blue.xyz>",
                "to": ["one@example.org", "two@example.org"],
                "cc": ["cc@example.org", "one@example.org"],
                "bcc": ["bcc@example.org"],
                "subject": "Report",
                "html": "<p>See <img src='cid:logo1'></p>",
                "text": "See attachment",
                "headers": {"In-Reply-To": "<msg-1@red2blue.xyz>", "References": "<msg-1@red2blue.xyz>"},
                "attachments": [
                    {"filename": "report.pdf", "content": att_b64, "contentType": "application/pdf"},
                    {"filename": "logo.png", "content": "data:image/png;base64," + att_b64,
                     "contentType": "image/png", "contentId": "<logo1>"},
                ],
            }
            with patch("httpx.post") as post:
                post.side_effect = [
                    httpx.Response(429, json={"message": "rate limit"}),
                    httpx.Response(200, json={"success": True, "message_ids": ["mt-99"]}),
                ]
                res = api.post("/v1/internal/mail-send", json=rich_msg, headers=good_headers)
                self.assertEqual(res.status_code, 200, res.text)
                self.assertEqual(res.json(), {"ok": True, "provider": "mailtrap", "channel": "Mailtrap", "id": "mt-99"})
                self.assertEqual([c.args[0] for c in post.call_args_list],
                                 ["https://api.postmarkapp.com/email", "https://send.api.mailtrap.io/api/send"])
                mt_payload = post.call_args_list[1].kwargs["json"]
                self.assertEqual(mt_payload["from"], {"email": "admin@notify.red2blue.xyz", "name": "Admin"})
                self.assertEqual(mt_payload["reply_to"], {"email": "admin@red2blue.xyz"})
                self.assertEqual(mt_payload["cc"], [{"email": "cc@example.org"}])
                self.assertEqual(mt_payload["bcc"], [{"email": "bcc@example.org"}])
                self.assertEqual(len(mt_payload["attachments"]), 2)
                self.assertEqual(mt_payload["attachments"][1]["disposition"], "inline")
                self.assertEqual(mt_payload["attachments"][1]["content_id"], "logo1")

            # 3) Test remaining providers (resend, mailjet, elastic with multipart attachments) when earlier ones fail:
            with patch("httpx.post") as post:
                post.side_effect = [
                    # postmark is still in 60s cooldown from 429; sender is skipped for attachments;
                    # mailtrap rejects (403); resend rate-limited (429); mailjet under review (401); elastic succeeds!
                    httpx.Response(403, json={"errors": ["forbidden"]}),
                    httpx.Response(429, json={"message": "daily quota"}),
                    httpx.Response(401, json={"ErrorMessage": "unauthorized"}),
                    httpx.Response(200, json={"blockers": [], "data": {"TransactionId": "el-777"}}),
                ]
                res = api.post("/v1/internal/mail-send", json=rich_msg, headers=good_headers)
                self.assertEqual(res.status_code, 200, res.text)
                self.assertEqual(res.json(), {"ok": True, "provider": "elastic", "channel": "Elastic Email", "id": "el-777"})
                self.assertEqual([c.args[0] for c in post.call_args_list], [
                    "https://send.api.mailtrap.io/api/send",
                    "https://api.resend.com/emails",
                    "https://api.mailjet.com/v3.1/send",
                    "https://api.elasticemail.com/v5/emails/transactional/with-attachments",
                ])
                # Resend adapted domain to mail.red2blue.xyz and kept Reply-To admin@red2blue.xyz
                rs_payload = post.call_args_list[1].kwargs["json"]
                self.assertEqual(rs_payload["from"], "Admin <admin@mail.red2blue.xyz>")
                self.assertEqual(rs_payload["reply_to"], "admin@red2blue.xyz")
                # Mailjet split regular and inlined attachments and adapted sender to verify@notify.red2blue.xyz
                mj_item = post.call_args_list[2].kwargs["json"]["Messages"][0]
                self.assertEqual(mj_item["From"], {"Email": "verify@notify.red2blue.xyz", "Name": "Admin"})
                self.assertEqual(mj_item["ReplyTo"], {"Email": "admin@red2blue.xyz"})
                self.assertEqual(len(mj_item["Attachments"]), 1)
                self.assertEqual(len(mj_item["InlinedAttachments"]), 1)
                # Elastic used multipart/form-data with raw attachment bytes
                self.assertIn("message", post.call_args_list[3].kwargs["data"])
                self.assertEqual(len(post.call_args_list[3].kwargs["files"]), 2)

            # 4) Also send one registration verification code (postmark & resend in 60s cooldown, sender gets it!)
            with patch("httpx.post", return_value=httpx.Response(200, json={"success": True})) as post:
                code_res = api.post("/v1/accounts/email-code", json={"code": self.invite, "email": self.email})
                self.assertEqual(code_res.status_code, 200)

            # 5) Check management UI overview separates verification codes vs cloud-mail counts and leaks no PII!
            mail_view = admin.post("/api/mail", json={}).json()
            by_id = {r["id"]: r for r in mail_view["channels"]}
            self.assertEqual((by_id["sender"]["usedDay"], by_id["sender"]["codeDay"], by_id["sender"]["cloudMailDay"],
                              by_id["sender"]["codeAccepted"], by_id["sender"]["cloudMailAccepted"]),
                             (2, 1, 1, 1, 1))
            self.assertEqual((by_id["mailtrap"]["usedDay"], by_id["mailtrap"]["codeDay"],
                              by_id["mailtrap"]["cloudMailDay"], by_id["mailtrap"]["cloudMailAccepted"]),
                             (2, 0, 2, 1))
            self.assertEqual((by_id["elastic"]["usedDay"], by_id["elastic"]["cloudMailDay"],
                              by_id["elastic"]["cloudMailAccepted"]),
                             (1, 1, 1))
            self.assertEqual((by_id["postmark"]["usedDay"], by_id["postmark"]["cloudMailDay"],
                              by_id["postmark"]["failed"]),
                             (2, 2, 2))
            raw_db = self.store.path.read_bytes().decode("latin1")
            for secret_or_pii in (shared_key, "external@example.org", "Report", "Greetings", "PDF-DATA"):
                self.assertNotIn(secret_or_pii, raw_db)

    def test_paired_mail_clients_lifecycle_status_quotas_and_rotation(self):
        from .admin import AdminStore, admin_for, initialize
        from .store import digest

        legacy_key = secrets.token_urlsafe(32)
        config = {
            "VERBA_MAIL_FROM": "verify@mail.red2blue.xyz",
            "VERBA_RESEND_API_KEY": secrets.token_hex(20),
            "VERBA_SENDER_API_KEY": secrets.token_hex(20),
        }
        routes = sender_from_env(config)
        setup = secrets.token_urlsafe(24)
        key_file = self.store.path.with_name("admin-passkey-clients.json")
        initialize(key_file, digest(setup), self.now)
        key_file.chmod(0o600)
        admin_origin = "https://admin.example.invalid"

        with TestClient(app_for(self.store, mail_sender=routes, internal_mail_key=legacy_key)) as api, \
                TestClient(admin_for(AdminStore(self.store.path, lambda: self.now), admin_origin, key_file,
                                     clock=lambda: self.now),
                           base_url=admin_origin, headers={"Origin": admin_origin}) as admin:
            with patch("cloud_server.admin.Passkeys.finish"):
                admin.post("/api/login", json={"ticket": "fixture", "credential": {}})

            # Enable Sender first, Resend second
            st = admin.post("/api/mail", json={}).json()
            self.assertEqual(st["endpoint"], "https://example.invalid/v1/internal/mail-send")
            self.assertEqual(st["statusEndpoint"], "https://example.invalid/v1/internal/mail-status")
            for idx, prov in enumerate(("sender", "resend"), 1):
                st = admin.post("/api/mail/update", json={
                    "id": prov, "position": idx, "enabled": True,
                    "daily": 50, "monthly": 500, "revision": st["revision"]
                }).json()

            # Create paired app with daily=1, monthly=5
            created = admin.post("/api/mail/clients/create", json={"name": "cloud-mail", "daily": 1, "monthly": 5})
            self.assertEqual(created.status_code, 200, created.text)
            bundle = created.json()
            app_id = bundle["client"]["id"]
            app_key = bundle["secret"]
            self.assertTrue(app_key.startswith("vfmail_"))
            self.assertEqual(bundle["header"], "X-Verba-Mail-Key")
            # Plaintext key never enters SQLite or subsequent /api/mail responses
            self.assertNotIn(app_key.encode(), self.store.path.read_bytes())
            self.assertNotIn(app_key, str(admin.post("/api/mail", json={}).json()))
            # Duplicate name rejected
            self.assertEqual(admin.post("/api/mail/clients/create", json={"name": "cloud-mail"}).status_code, 409)

            # GET /v1/internal/mail-status works for paired app without sending email
            status_res = api.get("/v1/internal/mail-status", headers={"X-Verba-Mail-Key": app_key})
            self.assertEqual(status_res.status_code, 200, status_res.text)
            status_json = status_res.json()
            self.assertTrue(status_json["ok"])
            self.assertEqual(status_json["app"]["name"], "cloud-mail")
            self.assertEqual(status_json["availableChannels"], 2)
            self.assertEqual(status_json["primaryChannel"], "Sender")
            self.assertNotIn("verify@mail.red2blue.xyz", str(status_json))

            # Send 1 email using paired app key -> succeeds and hits app daily limit (1) on 2nd call
            msg = {"from": "admin@red2blue.xyz", "to": ["ext@example.org"], "subject": "App Test", "text": "Hello"}
            with patch("httpx.post", return_value=httpx.Response(200, json={"success": True, "id": "s-1"})) as post:
                res1 = api.post("/v1/internal/mail-send", json=msg, headers={"X-Verba-Mail-Key": app_key})
                self.assertEqual(res1.status_code, 200, res1.text)
                self.assertEqual(res1.json()["app"], "cloud-mail")
                self.assertEqual(res1.json()["provider"], "sender")
                res2 = api.post("/v1/internal/mail-send", json=msg, headers={"X-Verba-Mail-Key": app_key})
                self.assertEqual((res2.status_code, res2.json()["error"]), (429, "mail_client_limit"))
                # Legacy env key still works independently!
                res_legacy = api.post("/v1/internal/mail-send", json=msg, headers={"X-Verba-Mail-Key": legacy_key})
                self.assertEqual(res_legacy.status_code, 200)
                self.assertEqual(post.call_count, 2)

            # Check per-app and legacy stats
            overview = admin.post("/api/mail", json={}).json()
            client_row = next(c for c in overview["clients"] if c["id"] == app_id)
            self.assertEqual((client_row["usedDay"], client_row["accepted"], client_row["lastProvider"]), (1, 1, "Sender"))
            self.assertEqual((overview["legacyRelay"]["usedDay"], overview["legacyRelay"]["accepted"]), (1, 1))
            sender_row = next(r for r in overview["channels"] if r["id"] == "sender")
            self.assertEqual(sender_row["cloudMailDay"], 2)

            # Disable app -> returns 403 mail_client_disabled
            upd = admin.post("/api/mail/clients/update", json={"id": app_id, "enabled": False, "daily": 10, "monthly": 100})
            self.assertEqual(upd.status_code, 200)
            self.assertEqual(api.get("/v1/internal/mail-status", headers={"X-Verba-Mail-Key": app_key}).status_code, 403)
            self.assertEqual(api.post("/v1/internal/mail-send", json=msg, headers={"X-Verba-Mail-Key": app_key}).json()["error"],
                             "mail_client_disabled")

            # Re-enable and rotate key -> old key rejected (401), new key works and keeps history
            admin.post("/api/mail/clients/update", json={"id": app_id, "enabled": True})
            rot = admin.post("/api/mail/clients/rotate", json={"id": app_id}).json()
            new_key = rot["secret"]
            self.assertNotEqual(new_key, app_key)
            self.assertEqual(api.get("/v1/internal/mail-status", headers={"X-Verba-Mail-Key": app_key}).status_code, 401)
            self.assertEqual(api.get("/v1/internal/mail-status", headers={"X-Verba-Mail-Key": new_key}).status_code, 200)
            self.assertEqual(rot["client"]["usedDay"], 1)

            # Revoke app -> key immediately invalid (401), channel stats remain intact
            deleted = admin.post("/api/mail/clients/delete", json={"id": app_id})
            self.assertEqual(deleted.status_code, 200)
            self.assertEqual(deleted.json()["clients"], [])
            self.assertEqual(api.get("/v1/internal/mail-status", headers={"X-Verba-Mail-Key": new_key}).status_code, 401)
            self.assertEqual(next(r for r in deleted.json()["channels"] if r["id"] == "sender")["cloudMailDay"], 2)
