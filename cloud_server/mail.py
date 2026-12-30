"""Invitation-bound email verification. No external call while holding SQLite locks."""
import hmac
import os
import re
import secrets

import httpx

from .store import Problem, credential, digest, require


def mailbox(value):
    require(isinstance(value, str) and value.isascii(), 400, "email_format")
    value = value.strip().lower()
    local, _, domain = value.partition("@")
    require(len(value) <= 254 and 1 <= len(local) <= 64
            and re.fullmatch(r"[a-z0-9_+%-]+(?:\.[a-z0-9_+%-]+)*", local)
            and re.fullmatch(r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}", domain),
            400, "email_format")
    return value


def sender_from_env():
    address = os.environ.get("VERBA_MAIL_FROM", "").strip()
    key = os.environ.get("VERBA_RESEND_API_KEY", "").strip()
    if not address and not key:
        return None
    if not key or not address:
        raise ValueError("Set both VERBA_MAIL_FROM and VERBA_RESEND_API_KEY")
    address = mailbox(address)

    def send(to, pin):
        try:
            result = httpx.post("https://api.resend.com/emails", timeout=8, trust_env=False,
                                headers={"Authorization": "Bearer " + key},
                                json={"from": f"素笺研习 <{address}>", "to": [to],
                                      "subject": "素笺研习 · 注册验证码",
                                      "text": f"你的注册验证码是 {pin}，5 分钟内有效。\n"
                                              "请勿将验证码转告他人。若你没有申请注册，请忽略此邮件。"})
            require(result.is_success, 503, "mail_unavailable")
        except httpx.HTTPError:
            raise Problem(503, "mail_unavailable") from None
    return send


class Verification:
    def __init__(self, store, send):
        self.store, self.send = store, send
        # Restart invalidates unredeemed challenges, never the rate limits or verified addresses.
        self.secret = secrets.token_bytes(32)
        with store.transaction() as (db, _):
            if send:
                db.execute("INSERT OR IGNORE INTO registration_policy VALUES (1)")
            self.required = bool(db.execute("SELECT 1 FROM registration_policy").fetchone())

    def _proof(self, key, address, pin):
        return hmac.digest(self.secret, (key + address + pin).encode("ascii"), "sha256")

    def issue(self, invite, email):
        require(self.send, 503, "mail_unavailable")
        key, email = credential(invite), mailbox(email)
        address, pin = digest(email), f"{secrets.randbelow(1_000_000):06d}"
        proof = self._proof(key, address, pin)
        with self.store.transaction() as (db, now):
            require(db.execute("SELECT 1 FROM invites WHERE hash=? AND expires>?", (key, now)).fetchone(),
                    400, "invalid_invite")
            db.execute("DELETE FROM mail_sends WHERE ts<=?", (now - 31 * 86400,))
            day, total = db.execute("SELECT count(CASE WHEN ts>? THEN 1 END),count(*) FROM mail_sends",
                                    (now - 86400,)).fetchone()
            count, latest = db.execute("SELECT count(*),max(ts) FROM mail_sends WHERE ts>? "
                                       "AND (invite=? OR recipient=?)", (now - 86400, key, address)).fetchone()
            require(total < 2700 and day < 90 and count < 5 and (latest is None or now - latest >= 60),
                    429, "mail_limit")
            db.execute("INSERT INTO mail_sends VALUES(?,?,?)", (now, key, address))
            db.execute("DELETE FROM mail_codes WHERE expires<=? OR invite=?", (now, key))
            db.execute("INSERT INTO mail_codes VALUES(?,?,?,?,5)", (key, address, proof, now + 300))
        try:
            self.send(email, pin)
        except Exception:
            with self.store.transaction() as (db, _):
                db.execute("DELETE FROM mail_codes WHERE invite=? AND proof=?", (key, proof))
            raise Problem(503, "mail_unavailable") from None

    def check(self, invite, email, pin):
        key, email = credential(invite), mailbox(email)
        require(isinstance(pin, str) and re.fullmatch("[0-9]{6}", pin), 400, "invalid_email_code")
        address = digest(email)
        expected = self._proof(key, address, pin)
        with self.store.transaction() as (db, now):
            row = db.execute("SELECT proof FROM mail_codes WHERE invite=? AND recipient=? "
                             "AND expires>? AND attempts>0", (key, address, now)).fetchone()
            valid = row and hmac.compare_digest(row[0], expected)
            if row and not valid:
                db.execute("UPDATE mail_codes SET attempts=attempts-1 WHERE invite=?", (key,))
        require(valid, 400, "invalid_email_code")
        # The registration transaction re-checks and consumes this exact challenge.
        return email, expected
