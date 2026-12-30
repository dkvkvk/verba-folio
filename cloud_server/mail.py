"""Invitation-bound email verification. No external call while holding SQLite locks."""
import hmac
import os
import re
import secrets
import stat

import httpx

from .store import Problem, credential, digest, require
from .mail_channels import CREDENTIALS, DAY, NAMES, ROUTES, Limited, Source, publish_sources, reserve, reserve_test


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


def _http_source(provider, sender, token, daily, monthly, *, secret=None):
    url = {
        "resend": "https://api.resend.com/emails",
        "sender": "https://api.sender.net/v2/message/send",
        "mailtrap": "https://send.api.mailtrap.io/api/send",
        "postmark": "https://api.postmarkapp.com/email",
        "mailjet": "https://api.mailjet.com/v3.1/send",
        "elastic": "https://api.elasticemail.com/v5/emails/transactional",
    }[provider]
    address = mailbox(sender)

    def send(to, subject, text, *, testing=False):
        payload = {"subject": subject, "text": text}
        options = {}
        headers = {"Accept": "application/json"}
        if provider in ROUTES:
            headers["Authorization"] = "Bearer " + token
        if provider == "resend":
            payload.update({"from": f"素笺研习 <{address}>", "to": [to]})
        elif provider == "postmark":
            headers["X-Postmark-Server-Token"] = token
            payload = {"From": address, "To": to, "Subject": subject, "TextBody": text}
        elif provider == "mailjet":
            options["auth"] = (token, secret)
            payload = {"Messages": [{"From": {"Email": address}, "To": [{"Email": to}],
                                     "Subject": subject, "TextPart": text}]}
        elif provider == "elastic":
            headers["X-Auth-Token"] = token
            payload = {"Recipients": {"To": [to]}, "Content": {"From": address, "Subject": subject,
                       "Body": [{"ContentType": "PlainText", "Content": text}]}}
        else:
            recipient = {"email": to}
            payload.update({"from": {"email": address, "name": "素笺研习"},
                            "to": recipient if provider == "sender" else [recipient]})
        try:
            result = httpx.post(url, timeout=8, trust_env=False, follow_redirects=False,
                                headers=headers, json=payload, **options)
            if result.status_code == 429:
                raise Limited
            if testing and result.status_code in (401, 403):
                raise Problem(503, "mail_test_auth")
            if testing and result.status_code in (400, 422):
                raise Problem(503, "mail_test_rejected")
            require(result.is_success, 503, "mail_unavailable")
            if provider == "resend" and not testing:
                return
            body = result.json()
            require(isinstance(body, dict), 503, "mail_unavailable")
            if provider == "resend":
                accepted = body.get("id")
            elif provider == "postmark":
                accepted = body.get("ErrorCode") == 0 and body.get("MessageID")
            elif provider == "mailjet":
                results = body.get("Messages")
                accepted = (isinstance(results, list) and len(results) == 1
                            and isinstance(results[0], dict) and results[0].get("Status") == "success")
            elif provider == "elastic":
                accepted = (not body.get("blockers") and isinstance(body.get("data"), dict)
                            and body["data"].get("TransactionId"))
            else:
                accepted = body.get("success") is True
            require(accepted, 503, "mail_unavailable")
        except (httpx.HTTPError, ValueError):
            raise Problem(503, "mail_unavailable") from None

    def deliver(to, pin):
        send(to, SUBJECT, _message(pin))

    def probe(to):
        name = NAMES[provider]
        send(to, f"素笺研习 · {name} 测试邮件",
             f"这封邮件由素笺研习管理台通过 {name} 发送。\n收到此邮件表示该渠道已送达你的邮箱。无需回复或输入验证码。",
             testing=True)

    return Source(address, daily, monthly, deliver if provider in ROUTES else None, probe)


def sending_config(directory):
    """Read optional channels only in the sending process. Never execute a shell file."""
    config = dict(os.environ)
    if os.name != "posix":
        return config
    prefixes = ("VERBA_SENDER_", "VERBA_MAILTRAP_", "VERBA_MAILJET_", "VERBA_POSTMARK_", "VERBA_ELASTIC_")
    try:
        fd = os.open(directory / "verba-mail-extra.env", os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "r", encoding="ascii") as stream:
            info = os.fstat(fd)
            if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid()
                    or stat.S_IMODE(info.st_mode) != 0o600 or info.st_size > 16384):
                return config
            lines = stream.read(16384).splitlines()
    except (OSError, UnicodeError):
        return config
    for line in lines:
        name, _, value = line.strip().partition("=")
        if name.startswith(prefixes) and value and value.isprintable():
            config.setdefault(name, value.strip())
    return config


def test_sources_from_env(config=None):
    """Test-only integrations cannot enable email registration or change its routing."""
    config = os.environ if config is None else config
    probes = {}
    for provider, var in (("postmark", "VERBA_POSTMARK_SERVER_TOKEN"), ("mailjet", "VERBA_MAILJET_API_KEY"),
                          ("elastic", "VERBA_ELASTIC_API_KEY")):
        address = config.get(f"VERBA_{provider.upper()}_FROM", "").strip()
        token = config.get(var, "").strip()
        secret = config.get("VERBA_MAILJET_SECRET_KEY", "").strip() if provider == "mailjet" else None
        if not address or not token or (provider == "mailjet" and not secret):
            continue
        try:
            probes[provider] = _http_source(provider, address, token, 5, 20, secret=secret)
        except Problem:
            # A malformed optional sender must never break registration.
            continue
    return probes


def sender_from_env(config=None):
    config = os.environ if config is None else config
    sources = {}
    address = config.get("VERBA_MAIL_FROM", "").strip()
    key = config.get(CREDENTIALS["resend"], "").strip()
    if bool(key) != bool(address):
        raise ValueError("Set both VERBA_MAIL_FROM and VERBA_RESEND_API_KEY")
    if key:
        sources["resend"] = _http_source("resend", address, key, 90, 2700)
    # Optional routes start disabled. These are conservative local thresholds,
    # not a claim about the provider's balance or the user's subscription.
    for provider, default_from in (("sender", "noreply@red2blue.xyz"), ("mailtrap", "verify@notify.red2blue.xyz")):
        token = config.get(CREDENTIALS[provider], "").strip()
        if not token:
            continue
        prefix = "VERBA_" + provider.upper() + "_"
        sender = config.get(prefix + "FROM", default_from).strip()
        day = config.get(prefix + "DAILY_LIMIT", "20").strip()
        month = config.get(prefix + "MONTHLY_LIMIT", "200").strip()
        if not (len(day) <= 7 and len(month) <= 7 and day.isdecimal() and month.isdecimal()
                and 0 < int(day) <= int(month) <= 1000000):
            continue
        try:
            sources[provider] = _http_source(provider, sender, token, int(day), int(month))
        except Problem:
            continue
    return sources or None


class Verification:
    def __init__(self, store, send, test_only=None):
        self.store = store
        self.sources = {"resend": Source("", 90, 2700, send)} if callable(send) else (send or {})
        self.probes = {**(test_only or {}), **self.sources}
        # Restart invalidates unredeemed challenges, never the rate limits or verified addresses.
        self.secret = secrets.token_bytes(32)
        with store.transaction() as (db, _):
            publish_sources(db, self.probes)
            if send:
                db.execute("INSERT OR IGNORE INTO registration_policy VALUES (1)")
            self.required = bool(db.execute("SELECT 1 FROM registration_policy").fetchone())

    def send_test(self, provider, email, revision):
        address = mailbox(email)
        source = self.probes.get(provider)
        require(source and source.probe, 409, "mail_test_config")
        key = "test:" + secrets.token_hex(16)
        with self.store.transaction() as (db, now):
            reserve_test(db, now, provider, revision, key)
        # Never fall back, never create a registration challenge and never persist the recipient.
        error = None
        try:
            source.probe(address)
            outcome = "accepted"
        except Limited:
            outcome, error = "limited", Problem(429, "mail_test_limited")
        except Exception as exc:
            outcome = "failed"
            error = exc if isinstance(exc, Problem) and exc.code in {"mail_test_auth", "mail_test_rejected"} \
                else Problem(503, "mail_test_unknown")
        with self.store.transaction() as (db, _):
            db.execute("UPDATE mail_delivery SET outcome=? WHERE ts=? AND invite=? AND provider=?",
                       (outcome, now, key, provider))
        if error:
            raise error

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
