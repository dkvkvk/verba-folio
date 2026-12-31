"""Invitation-bound email verification. No external call while holding SQLite locks."""
import base64
import binascii
import hmac
import json
import os
import re
import secrets
import stat

import httpx

from .store import Problem, credential, digest, require
from .mail_channels import (BEARER, CREDENTIALS, DAY, MAX_LIMIT, NAMES, Limited, Rejected, Source,
                            default_limits, lookup_client, overview, publish_sources, reserve, reserve_test)

INTERNAL_KEY_ENV = "VERBA_INTERNAL_MAIL_KEY"
MAX_ATTACHMENT_BYTES = 9 * 1024 * 1024
MAX_ATTACHMENTS = 20
MAX_RECIPIENTS = 50
SAFE_HEADERS = frozenset(("in-reply-to", "references"))


def mailbox(value):
    require(isinstance(value, str) and value.isascii(), 400, "email_format")
    value = value.strip().lower()
    local, _, domain = value.partition("@")
    require(len(value) <= 254 and 1 <= len(local) <= 64
            and re.fullmatch(r"[a-z0-9_+%-]+(?:\.[a-z0-9_+%-]+)*", local)
            and re.fullmatch(r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}", domain),
            400, "email_format")
    return value


def _clean_display_name(value):
    require(isinstance(value, str) and not any(c in value for c in "\r\n\x00"), 400, "email_format")
    cleaned = re.sub(r'[<>\"\\]+', "", value).strip()
    require(len(cleaned) <= 128, 400, "email_format")
    return cleaned


def parse_sender(value):
    if isinstance(value, dict):
        require(set(value) <= {"name", "email"} and "email" in value, 400, "email_format")
        return _clean_display_name(value.get("name") or ""), mailbox(value["email"])
    require(isinstance(value, str) and not any(c in value for c in "\r\n\x00"), 400, "email_format")
    raw = value.strip()
    if "<" in raw or ">" in raw:
        match = re.fullmatch(r"(.*)<([^<>]+)>", raw)
        require(match is not None, 400, "email_format")
        name = match.group(1).strip().strip('"').strip()
        return _clean_display_name(name), mailbox(match.group(2))
    return "", mailbox(raw)


def _parse_address_list(value, seen):
    if value is None or value == "":
        return []
    items = [value] if isinstance(value, (str, dict)) else value
    require(isinstance(items, list), 400, "email_format")
    out = []
    for item in items:
        if item is None or (isinstance(item, str) and not item.strip()):
            continue
        _, addr = parse_sender(item)
        if addr not in seen:
            seen.add(addr)
            out.append(addr)
    return out


def _parse_attachments(items):
    if items is None:
        return []
    require(isinstance(items, list) and len(items) <= MAX_ATTACHMENTS, 400, "invalid_attachment")
    out = []
    total_bytes = 0
    for item in items:
        require(isinstance(item, dict), 400, "invalid_attachment")
        allowed = {"filename", "content", "content_type", "contentType", "type", "content_id", "contentId",
                   "disposition", "size"}
        require(set(item) <= allowed, 400, "invalid_attachment")
        name = item.get("filename")
        require(isinstance(name, str) and not any(c in name for c in "\r\n\x00"), 400, "invalid_attachment")
        name = name.replace("\\", "/").rsplit("/", 1)[-1].strip()
        require(1 <= len(name) <= 255, 400, "invalid_attachment")
        encoded = item.get("content")
        require(isinstance(encoded, str) and encoded.strip(), 400, "invalid_attachment")
        raw_b64 = encoded.strip()
        if raw_b64.startswith("data:") and "," in raw_b64:
            raw_b64 = raw_b64.split(",", 1)[1]
        raw_b64 = re.sub(r"\s+", "", raw_b64)
        require(raw_b64.isascii() and len(raw_b64) > 0, 400, "invalid_attachment")
        # Pad if unpadded base64 was supplied.
        if len(raw_b64) % 4:
            require(len(raw_b64) % 4 in (2, 3), 400, "invalid_attachment")
            raw_b64 += "=" * (4 - len(raw_b64) % 4)
        try:
            decoded = base64.b64decode(raw_b64, validate=True)
        except (ValueError, binascii.Error):
            raise Problem(400, "invalid_attachment") from None
        total_bytes += len(decoded)
        require(total_bytes <= MAX_ATTACHMENT_BYTES, 413, "too_large")
        mime = item.get("content_type") or item.get("contentType") or (
            item.get("type") if isinstance(item.get("type"), str) else ""
        ) or "application/octet-stream"
        require(isinstance(mime, str) and 1 <= len(mime) <= 128 and mime.isascii()
                and not any(c in mime for c in "\r\n\x00;") and "/" in mime, 400, "invalid_attachment")
        cid = item.get("content_id") if "content_id" in item else item.get("contentId")
        clean_cid = ""
        if cid is not None and cid != "":
            require(isinstance(cid, str) and cid.isascii() and not any(c in cid for c in "\r\n\x00 "),
                    400, "invalid_attachment")
            clean_cid = cid.strip().strip("<>")
            require(1 <= len(clean_cid) <= 255 and not any(c in clean_cid for c in "<>"),
                    400, "invalid_attachment")
        disp = item.get("disposition") or ("inline" if clean_cid else "attachment")
        require(disp in ("inline", "attachment"), 400, "invalid_attachment")
        out.append({
            "filename": name,
            "content": base64.b64encode(decoded).decode("ascii"),
            "raw": decoded,
            "content_type": mime.strip(),
            "content_id": clean_cid,
            "disposition": disp,
        })
    return out


def validate_internal_mail(data):
    require(isinstance(data, dict))
    allowed = {"from", "to", "cc", "bcc", "subject", "html", "text", "attachments", "reply_to", "headers"}
    require(set(data) <= allowed and {"from", "to", "subject"} <= set(data))
    from_name, from_email = parse_sender(data["from"])
    seen = set()
    to = _parse_address_list(data["to"], seen)
    require(len(to) >= 1, 400, "email_format")
    cc = _parse_address_list(data.get("cc"), seen)
    bcc = _parse_address_list(data.get("bcc"), seen)
    require(len(to) + len(cc) + len(bcc) <= MAX_RECIPIENTS, 400, "recipient_limit")
    subject = data["subject"]
    require(isinstance(subject, str) and not any(c in subject for c in "\r\n\x00"), 400, "invalid_subject")
    subject = subject.strip()
    require(1 <= len(subject) <= 500, 400, "invalid_subject")
    html = data.get("html") or ""
    text = data.get("text") or ""
    require(isinstance(html, str) and isinstance(text, str) and "\x00" not in html and "\x00" not in text)
    require(bool(html.strip() or text.strip()), 400, "mail_body_required")
    reply_to = ""
    if data.get("reply_to"):
        _, reply_to = parse_sender(data["reply_to"])
    extra_headers = {}
    if data.get("headers") is not None:
        raw_headers = data["headers"]
        require(isinstance(raw_headers, dict) and len(raw_headers) <= 8)
        for k, v in raw_headers.items():
            require(isinstance(k, str) and k.lower() in SAFE_HEADERS
                    and isinstance(v, str) and 1 <= len(v.strip()) <= 998
                    and v.isascii() and not any(c in v for c in "\r\n\x00"))
            canonical = "In-Reply-To" if k.lower() == "in-reply-to" else "References"
            extra_headers[canonical] = v.strip()
    attachments = _parse_attachments(data.get("attachments"))
    return {
        "from_name": from_name,
        "from_email": from_email,
        "to": to,
        "cc": cc,
        "bcc": bcc,
        "subject": subject,
        "html": html,
        "text": text,
        "reply_to": reply_to,
        "headers": extra_headers,
        "attachments": attachments,
    }


def internal_key_from_env(config=None):
    config = os.environ if config is None else config
    key = config.get(INTERNAL_KEY_ENV, "").strip()
    if not key:
        return None
    if not re.fullmatch(r"[!-~]{24,512}", key):
        raise ValueError("Check VERBA_INTERNAL_MAIL_KEY")
    return key


SUBJECT = "素笺研习 · 注册验证码"


def _message(pin):
    return f"你的注册验证码是 {pin}，5 分钟内有效。\n请勿将验证码转告他人。若你没有申请注册，请忽略此邮件。"


def _extract_error_text(body):
    if not isinstance(body, dict):
        return ""
    parts = []
    for key in ("ErrorCode", "ErrorMessage", "Message", "message", "error", "Error", "errors"):
        val = body.get(key)
        if val is not None:
            parts.append(json.dumps(val, ensure_ascii=False) if isinstance(val, (dict, list)) else str(val))
    msgs = body.get("Messages")
    if isinstance(msgs, list):
        for item in msgs[:2]:
            if isinstance(item, dict):
                for key in ("Status", "Errors"):
                    val = item.get(key)
                    if val is not None:
                        parts.append(json.dumps(val, ensure_ascii=False) if isinstance(val, (dict, list)) else str(val))
    blockers = body.get("blockers")
    if isinstance(blockers, list) and blockers:
        parts.append(json.dumps(blockers, ensure_ascii=False))
    return " ".join(parts).lower()


def _classify_test_failure(provider, status_code, body):
    text = _extract_error_text(body)
    err_code = body.get("ErrorCode") if isinstance(body, dict) else None
    if provider == "postmark":
        if err_code in (405, 412) or "pending approval" in text or "not approved" in text:
            return "mail_test_blocked"
        if err_code in (400, 401) or "sender signature" in text:
            return "mail_test_sender"
    if provider == "mailjet":
        if err_code == "mj-0001" or "temporarily blocked" in text:
            return "mail_test_blocked"
        if "send-0008" in text:
            return "mail_test_sender"
    if provider == "elastic" and isinstance(body, dict) and body.get("blockers"):
        if "sender" in text or "domain" in text:
            return "mail_test_sender"
        return "mail_test_blocked"
    blocked_markers = (
        "temporarily blocked", "account is blocked", "account blocked", "suspended",
        "pending approval", "under review", "compliance", "demo domain",
        "only send testing emails to your own", "account is not active", "account disabled",
    )
    if any(m in text for m in blocked_markers):
        return "mail_test_blocked"
    sender_markers = (
        "domain is not verified", "domain not verified", "sender address", "sender signature",
        "not validated", "not verified", "unverified", "verify your domain", "from address",
    )
    if any(m in text for m in sender_markers):
        return "mail_test_sender"
    if status_code in (401, 403):
        return "mail_test_auth"
    return "mail_test_rejected"


def _http_source(provider, sender, token, daily, monthly, *, secret=None, generation=""):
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
        if provider in BEARER:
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
        except (httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout):
            if testing:
                raise Problem(503, "mail_test_unknown") from None
            raise Rejected from None
        except httpx.HTTPError:
            raise Problem(503, "mail_unavailable") from None
        if result.status_code == 429:
            raise Limited
        body = None
        if not (provider == "resend" and not testing and result.is_success):
            try:
                body = result.json()
            except ValueError:
                body = None
        if not result.is_success:
            if testing:
                raise Problem(503, _classify_test_failure(provider, result.status_code, body))
            raise Rejected
        if provider == "resend" and not testing:
            return
        if not isinstance(body, dict):
            raise Problem(503, "mail_test_unknown" if testing else "mail_unavailable")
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
        if not accepted:
            if testing:
                raise Problem(503, _classify_test_failure(provider, result.status_code, body))
            raise Rejected

    def deliver(to, pin):
        send(to, SUBJECT, _message(pin))

    def probe(to):
        name = NAMES[provider]
        send(to, f"素笺研习 · {name} 测试邮件",
             f"这封邮件由素笺研习管理台通过 {name} 发送。\n收到此邮件表示该渠道已送达你的邮箱。无需回复或输入验证码。",
             testing=True)

    def send_rich(msg):
        _, _, src_domain = address.partition("@")
        req_local, _, req_domain = msg["from_email"].partition("@")
        if req_domain == src_domain and provider in ("resend", "sender", "mailtrap", "postmark"):
            from_addr = msg["from_email"]
        elif req_domain != src_domain and provider in ("resend", "sender", "mailtrap"):
            from_addr = f"{req_local}@{src_domain}"
        else:
            from_addr = address
        display = msg["from_name"] or req_local
        formatted_from = f"{display} <{from_addr}>" if display else from_addr
        reply_to = msg["reply_to"] or (msg["from_email"] if from_addr != msg["from_email"] else "")
        headers = {"Accept": "application/json"}
        options = {}
        target_url = url
        if provider in BEARER:
            headers["Authorization"] = "Bearer " + token
        if provider == "resend":
            payload = {"from": formatted_from, "to": msg["to"], "subject": msg["subject"]}
            if msg["cc"]:
                payload["cc"] = msg["cc"]
            if msg["bcc"]:
                payload["bcc"] = msg["bcc"]
            if reply_to:
                payload["reply_to"] = reply_to
            if msg["html"]:
                payload["html"] = msg["html"]
            if msg["text"]:
                payload["text"] = msg["text"]
            if msg["headers"]:
                payload["headers"] = dict(msg["headers"])
            if msg["attachments"]:
                payload["attachments"] = [
                    {"filename": a["filename"], "content": a["content"], "content_type": a["content_type"],
                     **({"content_id": a["content_id"]} if a["content_id"] else {})}
                    for a in msg["attachments"]
                ]
            options["json"] = payload
        elif provider == "postmark":
            headers["X-Postmark-Server-Token"] = token
            payload = {"From": formatted_from, "To": ", ".join(msg["to"]), "Subject": msg["subject"]}
            if msg["cc"]:
                payload["Cc"] = ", ".join(msg["cc"])
            if msg["bcc"]:
                payload["Bcc"] = ", ".join(msg["bcc"])
            if reply_to:
                payload["ReplyTo"] = reply_to
            if msg["html"]:
                payload["HtmlBody"] = msg["html"]
            if msg["text"]:
                payload["TextBody"] = msg["text"]
            if msg["headers"]:
                payload["Headers"] = [{"Name": k, "Value": v} for k, v in msg["headers"].items()]
            if msg["attachments"]:
                payload["Attachments"] = [
                    {"Name": a["filename"], "Content": a["content"], "ContentType": a["content_type"],
                     **({"ContentID": "cid:" + a["content_id"]} if a["content_id"] else {})}
                    for a in msg["attachments"]
                ]
            options["json"] = payload
        elif provider == "mailtrap":
            payload = {
                "from": {"email": from_addr, **({"name": display} if display else {})},
                "to": [{"email": x} for x in msg["to"]],
                "subject": msg["subject"],
            }
            if msg["cc"]:
                payload["cc"] = [{"email": x} for x in msg["cc"]]
            if msg["bcc"]:
                payload["bcc"] = [{"email": x} for x in msg["bcc"]]
            if reply_to:
                payload["reply_to"] = {"email": reply_to}
            if msg["html"]:
                payload["html"] = msg["html"]
            if msg["text"]:
                payload["text"] = msg["text"]
            if msg["headers"]:
                payload["headers"] = dict(msg["headers"])
            if msg["attachments"]:
                payload["attachments"] = [
                    {"filename": a["filename"], "content": a["content"], "type": a["content_type"],
                     "disposition": "inline" if a["content_id"] else a["disposition"],
                     **({"content_id": a["content_id"]} if a["content_id"] else {})}
                    for a in msg["attachments"]
                ]
            options["json"] = payload
        elif provider == "mailjet":
            options["auth"] = (token, secret)
            item = {
                "From": {"Email": from_addr, **({"Name": display} if display else {})},
                "To": [{"Email": x} for x in msg["to"]],
                "Subject": msg["subject"],
            }
            if msg["cc"]:
                item["Cc"] = [{"Email": x} for x in msg["cc"]]
            if msg["bcc"]:
                item["Bcc"] = [{"Email": x} for x in msg["bcc"]]
            if reply_to:
                item["ReplyTo"] = {"Email": reply_to}
            if msg["html"]:
                item["HTMLPart"] = msg["html"]
            if msg["text"]:
                item["TextPart"] = msg["text"]
            if msg["headers"]:
                item["Headers"] = dict(msg["headers"])
            regular = [a for a in msg["attachments"] if not a["content_id"]]
            inlined = [a for a in msg["attachments"] if a["content_id"]]
            if regular:
                item["Attachments"] = [
                    {"ContentType": a["content_type"], "Filename": a["filename"], "Base64Content": a["content"]}
                    for a in regular
                ]
            if inlined:
                item["InlinedAttachments"] = [
                    {"ContentType": a["content_type"], "Filename": a["filename"],
                     "ContentID": a["content_id"], "Base64Content": a["content"]}
                    for a in inlined
                ]
            options["json"] = {"Messages": [item]}
        elif provider == "elastic":
            headers["X-Auth-Token"] = token
            recipients = {"To": msg["to"]}
            if msg["cc"]:
                recipients["CC"] = msg["cc"]
            if msg["bcc"]:
                recipients["BCC"] = msg["bcc"]
            parts = []
            if msg["html"]:
                parts.append({"ContentType": "Html", "Content": msg["html"]})
            if msg["text"]:
                parts.append({"ContentType": "PlainText", "Content": msg["text"]})
            content_obj = {"From": formatted_from, "Subject": msg["subject"], "Body": parts}
            if reply_to:
                content_obj["ReplyTo"] = reply_to
            if msg["headers"]:
                content_obj["Headers"] = dict(msg["headers"])
            payload = {"Recipients": recipients, "Content": content_obj}
            if msg["attachments"]:
                target_url = url + "/with-attachments"
                options["data"] = {"message": json.dumps(payload)}
                options["files"] = [("attachments", (a["filename"], a["raw"], a["content_type"]))
                                    for a in msg["attachments"]]
            else:
                options["json"] = payload
        else:
            payload = {
                "from": {"email": from_addr, "name": display or "Mail"},
                "to": {"email": msg["to"][0]},
                "subject": msg["subject"],
            }
            if msg["html"]:
                payload["html"] = msg["html"]
            if msg["text"]:
                payload["text"] = msg["text"]
            options["json"] = payload
        try:
            result = httpx.post(target_url, timeout=httpx.Timeout(15.0, connect=5.0),
                                trust_env=False, follow_redirects=False, headers=headers, **options)
        except (httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout):
            raise Rejected from None
        except httpx.HTTPError:
            raise Problem(503, "mail_unavailable") from None
        if result.status_code == 429:
            raise Limited
        if not result.is_success:
            raise Rejected
        try:
            body = result.json()
        except ValueError:
            raise Problem(503, "mail_unavailable") from None
        if not isinstance(body, dict):
            raise Rejected
        if provider == "resend":
            msg_id = body.get("id")
        elif provider == "postmark":
            msg_id = body.get("ErrorCode") == 0 and body.get("MessageID")
        elif provider == "mailjet":
            results = body.get("Messages")
            ok = (isinstance(results, list) and len(results) == 1
                  and isinstance(results[0], dict) and results[0].get("Status") == "success")
            to_list = results[0].get("To") if ok else None
            msg_id = (str(to_list[0].get("MessageID") or "accepted")
                      if ok and isinstance(to_list, list) and to_list and isinstance(to_list[0], dict)
                      else ("accepted" if ok else None))
        elif provider == "elastic":
            msg_id = (not body.get("blockers") and isinstance(body.get("data"), dict)
                      and body["data"].get("TransactionId"))
        elif provider == "mailtrap":
            ids = body.get("message_ids")
            msg_id = (str(ids[0]) if body.get("success") is True and isinstance(ids, list) and ids
                      else ("accepted" if body.get("success") is True else None))
        else:
            msg_id = str(body.get("id") or "accepted") if body.get("success") is True else None
        if not msg_id:
            raise Rejected
        return str(msg_id)

    return Source(address, daily, monthly, deliver, probe, generation, send_rich)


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
        if (name.startswith(prefixes) or name == INTERNAL_KEY_ENV) and value and value.isprintable():
            config.setdefault(name, value.strip())
    return config


DEFAULT_FROM = {"sender": "noreply@red2blue.xyz", "mailtrap": "verify@notify.red2blue.xyz"}


def source_for(provider, config, generation=""):
    prefix = "VERBA_" + provider.upper() + "_"
    sender_var = "VERBA_MAIL_FROM" if provider == "resend" else prefix + "FROM"
    sender = config.get(sender_var, DEFAULT_FROM.get(provider, "")).strip()
    key = config.get(CREDENTIALS[provider], "").strip()
    secret = config.get("VERBA_MAILJET_SECRET_KEY", "").strip() if provider == "mailjet" else None
    if not sender or not key or (provider == "mailjet" and not secret):
        return None
    default_day, default_month = default_limits(provider)
    day = config.get(prefix + "DAILY_LIMIT", str(default_day)).strip()
    month = config.get(prefix + "MONTHLY_LIMIT", str(default_month)).strip()
    if not (len(day) <= 7 and len(month) <= 7 and day.isdecimal() and month.isdecimal()
            and 0 < int(day) <= int(month) <= MAX_LIMIT):
        return None
    return _http_source(provider, sender, key, int(day), int(month), secret=secret, generation=generation)


def sender_from_env(config=None):
    config = os.environ if config is None else config
    sources = {}
    address = config.get("VERBA_MAIL_FROM", "").strip()
    key = config.get(CREDENTIALS["resend"], "").strip()
    if bool(key) != bool(address):
        raise ValueError("Set both VERBA_MAIL_FROM and VERBA_RESEND_API_KEY")
    if key:
        primary = source_for("resend", config)
        if not primary:
            raise ValueError("Check Resend limits")
        sources["resend"] = primary
    # Optional routes start disabled. These are conservative local thresholds,
    # not a claim about the provider's balance or the user's subscription.
    for provider in NAMES:
        if provider == "resend":
            continue
        try:
            source = source_for(provider, config)
            if source:
                sources[provider] = source
        except Problem:
            continue
    return sources or None


class Verification:
    def __init__(self, store, send, connections=None, *, internal_key=None):
        self.store = store
        self.connections = connections
        self.internal_key = internal_key
        self.sources = {"resend": Source("", 90, 2700, send)} if callable(send) else dict(send or {})
        if connections:
            self.sources.update(connections.load())
        # Restart invalidates unredeemed challenges, never the rate limits or verified addresses.
        self.secret = secrets.token_bytes(32)
        with store.transaction() as (db, _):
            publish_sources(db, self.sources)
            if self.sources:
                db.execute("INSERT OR IGNORE INTO registration_policy VALUES (1)")
            self.required = bool(db.execute("SELECT 1 FROM registration_policy").fetchone())

    def verify_internal_key(self, provided):
        with self.store.transaction(write=False) as (db, now):
            if isinstance(provided, str) and provided:
                client, has_clients = lookup_client(db, now, digest(provided))
                if client is not None:
                    return client
            else:
                _, has_clients = lookup_client(db, now, "")
        require(self.internal_key or has_clients, 503, "internal_mail_disabled")
        require(isinstance(provided, str) and bool(provided), 401, "invalid_mail_key")
        require(self.internal_key and hmac.compare_digest(digest(provided), digest(self.internal_key)),
                401, "invalid_mail_key")
        return {"id": "legacy", "name": "env-default", "daily": 0, "monthly": 0, "usedDay": 0, "usedMonth": 0}

    def internal_status(self, client):
        with self.store.transaction(write=False) as (db, now):
            state = overview(db, now)
            channels = [
                {
                    "id": r["id"],
                    "name": r["name"],
                    "available": r["available"],
                    "remainingDay": max(0, r["daily"] - r["usedDay"]) if r["active"] else 0,
                    "remainingMonth": max(0, r["monthly"] - r["usedMonth"]) if r["active"] else 0,
                }
                for r in state["channels"] if r["active"]
            ]
            app_info = {"id": client["id"], "name": client["name"],
                        "daily": client["daily"], "monthly": client["monthly"]}
            if client["id"] == "legacy":
                app_info["usedDay"] = state["legacyRelay"]["usedDay"]
                app_info["usedMonth"] = state["legacyRelay"]["usedMonth"]
            else:
                match = next((c for c in state["clients"] if c["id"] == client["id"]), None)
                app_info["usedDay"] = match["usedDay"] if match else 0
                app_info["usedMonth"] = match["usedMonth"] if match else 0
            live = [c for c in channels if c["available"]]
            return {
                "ok": True,
                "app": app_info,
                "availableChannels": len(live),
                "primaryChannel": live[0]["name"] if live else "",
                "channels": channels,
            }

    def send_internal(self, data, client=None):
        msg = validate_internal_mail(data)
        deliverable = {p: s for p, s in self.sources.items() if s.send_mail}
        require(deliverable, 503, "mail_unavailable")
        excluded = set()
        if msg["attachments"] or len(msg["to"]) > 1 or msg["cc"] or msg["bcc"]:
            excluded.add("sender")
        cid = client["id"] if client and client.get("id") and client["id"] != "legacy" else ""
        key = f"app:{cid}:{secrets.token_hex(12)}" if cid else ("cloudmail:" + secrets.token_hex(16))
        attempted = 0
        last_outcome = "failed"
        while True:
            with self.store.transaction() as (db, now):
                db.execute("DELETE FROM mail_delivery WHERE ts<=?", (now - 31 * DAY,))
                if cid and attempted == 0:
                    row = db.execute("SELECT enabled,daily,monthly FROM mail_clients WHERE id=?", (cid,)).fetchone()
                    require(row is not None and bool(row["enabled"]), 403, "mail_client_disabled")
                    if row["daily"] > 0 or row["monthly"] > 0:
                        prefix = f"app:{cid}:%"
                        used_day, used_month = db.execute(
                            "SELECT count(CASE WHEN ts>? THEN 1 END), count(*) FROM mail_delivery "
                            "WHERE ts>? AND invite LIKE ?",
                            (now - DAY, now - 31 * DAY, prefix)
                        ).fetchone()
                        require((not row["daily"] or used_day < row["daily"])
                                and (not row["monthly"] or used_month < row["monthly"]),
                                429, "mail_client_limit")
                try:
                    provider = reserve(db, now, key, deliverable, now, excluded)
                except Problem:
                    if attempted:
                        if last_outcome == "limited":
                            raise Problem(429, "mail_limit") from None
                        raise Problem(503, "mail_unavailable") from None
                    raise
            attempted += 1
            fatal = False
            msg_id = ""
            try:
                msg_id = deliverable[provider].send_mail(msg)
                outcome = "accepted"
            except Limited:
                outcome = "limited"
            except Rejected:
                outcome = "failed"
            except Exception:
                outcome, fatal = "failed", True
            with self.store.transaction() as (db, _):
                db.execute("UPDATE mail_delivery SET outcome=? WHERE ts=? AND invite=? AND provider=?",
                           (outcome, now, key, provider))
                if outcome == "accepted" and cid:
                    db.execute("UPDATE mail_clients SET last_used=? WHERE id=?", (now, cid))
            if outcome == "accepted":
                result = {"ok": True, "provider": provider, "channel": NAMES[provider], "id": msg_id}
                if cid and client:
                    result["app"] = client["name"]
                return result
            if fatal:
                raise Problem(503, "mail_unavailable")
            last_outcome = outcome
            excluded.add(provider)

    def send_test(self, provider, email, revision):
        address = mailbox(email)
        source = self.sources.get(provider)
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
            known = {"mail_test_auth", "mail_test_blocked", "mail_test_sender", "mail_test_rejected"}
            error = exc if isinstance(exc, Problem) and exc.code in known \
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
        last_outcome = "failed"
        while True:
            attempted.add(provider)
            ambiguous = False
            try:
                self.sources[provider].deliver(email, pin)
                outcome = "accepted"
            except Limited:
                outcome = "limited"
            except Rejected:
                outcome = "failed"
            except Exception:
                # A timeout may occur after acceptance. Do not send the code twice.
                outcome, ambiguous = "failed", True
            with self.store.transaction() as (db, current):
                db.execute("UPDATE mail_delivery SET outcome=? WHERE ts=? AND invite=? AND provider=?",
                           (outcome, now, key, provider))
                if outcome == "accepted":
                    return
                last_outcome = outcome
                if not ambiguous and db.execute(
                        "SELECT 1 FROM mail_codes WHERE invite=? AND proof=? AND expires>?",
                        (key, proof, current)).fetchone():
                    try:
                        provider = reserve(db, current, key, self.sources, now, attempted)
                        continue
                    except Problem:
                        pass
                db.execute("DELETE FROM mail_codes WHERE invite=? AND proof=?", (key, proof))
            if last_outcome == "limited":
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
