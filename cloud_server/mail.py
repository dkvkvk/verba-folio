"""Invitation-bound email verification. No external call while holding SQLite locks."""
import hmac
import os
import re
import secrets

import httpx

from .store import Problem, credential, digest, require
from .mail_channels import CREDENTIALS, DAY, Limited, Source, publish_sources, reserve


def mailbox(value):
    require(isinstance(value, str) and value.isascii(), 400, "email_format")
    value = value.strip().lower()
    local, _, domain = value.partition("@")
    require(len(value) <= 254 and 1 <= len(local) <= 64
            and re.fullmatch(r"[a-z0-9_+%-]+(?:\.[a-z0-9_+%-]+)*", local)
            and re.fullmatch(r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}", domain),
            400, "email_format")
    return value


SUBJECT = "素笺研习 · 注册验证码"


def _message(pin):
    return f"你的注册验证码是 {pin}，5 分钟内有效。\n请勿将验证码转告他人。若你没有申请注册，请忽略此邮件。"


def _http_source(provider, sender, token, daily, monthly):
    url = {
        "resend": "https://api.resend.com/emails",
        "sender": "https://api.sender.net/v2/message/send",
        "mailtrap": "https://send.api.mailtrap.io/api/send",
    }[provider]
    address = mailbox(sender)

    def deliver(to, pin):
        payload = {"subject": SUBJECT, "text": _message(pin)}
        if provider == "resend":
            payload.update({"from": f"素笺研习 <{address}>", "to": [to]})
        else:
            recipient = {"email": to}
            payload.update({"from": {"email": address, "name": "素笺研习"},
                            "to": recipient if provider == "sender" else [recipient]})
        try:
            result = httpx.post(url, timeout=8, trust_env=False, follow_redirects=False,
                                headers={"Authorization": "Bearer " + token, "Accept": "application/json"},
                                json=payload)
            if result.status_code == 429:
                raise Limited
            require(result.is_success, 503, "mail_unavailable")
            if provider != "resend":
                body = result.json()
                require(isinstance(body, dict) and body.get("success") is True, 503, "mail_unavailable")
        except (httpx.HTTPError, ValueError):
            raise Problem(503, "mail_unavailable") from None
    return Source(address, daily, monthly, deliver)


def sender_from_env():
    sources = {}
    address = os.environ.get("VERBA_MAIL_FROM", "").strip()
    key = os.environ.get(CREDENTIALS["resend"], "").strip()
    if bool(key) != bool(address):
        raise ValueError("Set both VERBA_MAIL_FROM and VERBA_RESEND_API_KEY")
    if key:
        sources["resend"] = _http_source("resend", address, key, 90, 2700)
    # Optional routes start disabled. These are conservative local thresholds,
    # not a claim about the provider's balance or the user's subscription.
    for provider, default_from in (("sender", "noreply@red2blue.xyz"), ("mailtrap", "verify@notify.red2blue.xyz")):
        token = os.environ.get(CREDENTIALS[provider], "").strip()
        if not token:
            continue
        prefix = "VERBA_" + provider.upper() + "_"
        sender = os.environ.get(prefix + "FROM", default_from).strip()
        day = os.environ.get(prefix + "DAILY_LIMIT", "20").strip()
        month = os.environ.get(prefix + "MONTHLY_LIMIT", "200").strip()
        if not (day.isdecimal() and month.isdecimal() and 0 < int(day) <= int(month) <= 1000000):
            raise ValueError("Check " + prefix + " quota ceilings")
        sources[provider] = _http_source(provider, sender, token, int(day), int(month))
    return sources or None


class Verification:
    def __init__(self, store, send):
        self.store = store
        self.sources = {"resend": Source("", 90, 2700, send)} if callable(send) else (send or {})
        # Restart invalidates unredeemed challenges, never the rate limits or verified addresses.
        self.secret = secrets.token_bytes(32)
        with store.transaction() as (db, _):
            publish_sources(db, self.sources)
            if send:
                db.execute("INSERT OR IGNORE INTO registration_policy VALUES (1)")
            self.required = bool(db.execute("SELECT 1 FROM registration_policy").fetchone())

    def _proof(self, key, address, pin):
        return hmac.digest(self.secret, (key + address + pin).encode("ascii"), "sha256")

    def issue(self, invite, email):
        require(self.sources, 503, "mail_unavailable")
        key, email = credential(invite), mailbox(email)
        address, pin = digest(email), f"{secrets.randbelow(1_000_000):06d}"
        proof = self._proof(key, address, pin)
        with self.store.transaction() as (db, now):
            require(db.execute("SELECT 1 FROM invites WHERE hash=? AND expires>?", (key, now)).fetchone(),
                    400, "invalid_invite")
            db.execute("DELETE FROM mail_sends WHERE ts<=?", (now - 31 * DAY,))
            db.execute("DELETE FROM mail_delivery WHERE ts<=?", (now - 31 * DAY,))
            count, latest = db.execute("SELECT count(*),max(ts) FROM mail_sends WHERE ts>? "
                                       "AND (invite=? OR recipient=?)", (now - 86400, key, address)).fetchone()
            require(count < 5 and (latest is None or now - latest >= 60), 429, "mail_limit")
            provider = reserve(db, now, key, self.sources, now)
            db.execute("INSERT INTO mail_sends(ts,invite,recipient) VALUES(?,?,?)", (now, key, address))
            db.execute("DELETE FROM mail_codes WHERE expires<=? OR invite=?", (now, key))
            db.execute("INSERT INTO mail_codes VALUES(?,?,?,?,5)", (key, address, proof, now + 300))
        attempted = set()
        while True:
            attempted.add(provider)
            try:
                self.sources[provider].deliver(email, pin)
                outcome = "accepted"
            except Limited:
                outcome = "limited"
            except Exception:
                # A timeout may occur after acceptance. Do not send the code twice.
                outcome = "failed"
            with self.store.transaction() as (db, current):
                db.execute("UPDATE mail_delivery SET outcome=? WHERE ts=? AND invite=? AND provider=?",
                           (outcome, now, key, provider))
                if outcome == "accepted":
                    return
                if outcome == "limited" and db.execute(
                        "SELECT 1 FROM mail_codes WHERE invite=? AND proof=? AND expires>?",
                        (key, proof, current)).fetchone():
                    try:
                        provider = reserve(db, current, key, self.sources, now, attempted)
                        continue
                    except Problem:
                        pass
                db.execute("DELETE FROM mail_codes WHERE invite=? AND proof=?", (key, proof))
            if outcome == "limited":
                raise Problem(429, "mail_limit")
            raise Problem(503, "mail_unavailable")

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
