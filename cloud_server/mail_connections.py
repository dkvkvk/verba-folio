"""Write-only operator connections. The sending process owns the private files."""
import os
import re
import secrets
import stat
import tempfile
import threading
from pathlib import Path

from .mail import mailbox, source_for
from .mail_channels import CREDENTIALS, NAMES, overview, publish_sources
from .store import Problem, require

PROVIDERS = frozenset(NAMES)


def validate(data):
    require(isinstance(data, dict))
    provider = data.get("id")
    require(isinstance(provider, str) and provider in PROVIDERS, 403, "mail_protected")
    fields = {"id", "revision", "sender", "key"}
    if provider == "mailjet":
        fields.add("secret")
    require(set(data) == fields)
    require(isinstance(data["revision"], str) and re.fullmatch("[a-f0-9]{64}", data["revision"]))
    require(mailbox(data["sender"]) == data["sender"].lower(), 400, "email_format")
    for field in ("key", "secret"):
        if field in data:
            require(isinstance(data[field], str) and re.fullmatch(r"[!-~]{8,2048}", data[field]),
                    400, "mail_key_format")
    if provider == "mailjet":
        require(":" not in data["key"], 400, "mail_key_format")


def _fields(provider):
    sender = "VERBA_MAIL_FROM" if provider == "resend" else f"VERBA_{provider.upper()}_FROM"
    fields = {"sender": sender, "key": CREDENTIALS[provider]}
    if provider == "mailjet":
        fields["secret"] = "VERBA_MAILJET_SECRET_KEY"
    return fields


def _read(path):
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except FileNotFoundError:
        return None
    with os.fdopen(fd, "rb") as stream:
        st = os.fstat(fd)
        require(stat.S_ISREG(st.st_mode) and st.st_uid == os.geteuid() and st.st_nlink == 1
                and stat.S_IMODE(st.st_mode) == 0o600 and 0 < st.st_size <= 8192,
                409, "mail_protected")
        return stream.read(8192)


def _write(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".verba-mail-", suffix=".tmp", delete=False) as f:
        tmp = Path(f.name)
        try:
            os.fchmod(f.fileno(), 0o600)
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
            f.close()
            os.replace(tmp, path)
        finally:
            tmp.unlink(missing_ok=True)


class MailConnections:
    def __init__(self, directory, env):
        self.directory = Path(directory).resolve()
        self.lock = threading.Lock()
        self.protected = set()
        self.limits = {k: v for k, v in env.items() if k.startswith("VERBA_") and k.endswith("_LIMIT")}

    def path(self, provider):
        require(provider in PROVIDERS, 403, "mail_protected")
        return self.directory / f"verba-mail-{provider}.env"

    def _source(self, provider, content):
        fields = _fields(provider)
        lines = content.decode("ascii").splitlines()
        values = dict(line.split("=", 1) for line in lines)
        require(len(lines) == len(values) and set(values) == set(fields.values()) | {"GENERATION"},
                409, "mail_protected")
        generation = values.pop("GENERATION")
        require(re.fullmatch("[a-f0-9]{32}", generation), 409, "mail_protected")
        validate(dict(id=provider, revision="0" * 64, **{k: values[v] for k, v in fields.items()}))
        source = source_for(provider, {**self.limits, **values}, generation)
        require(source is not None, 409, "mail_protected")
        return source

    def load(self):
        sources = {}
        if os.name != "posix":
            return sources
        for provider in PROVIDERS - self.protected:
            try:
                content = _read(self.path(provider))
                if content is not None:
                    sources[provider] = self._source(provider, content)
            except (Problem, OSError, ValueError):
                # An unreadable optional credential cannot interrupt the primary channel.
                self.protected.add(provider)
        return sources

    def save(self, verification, data):
        validate(data)
        provider = data["id"]
        require(provider not in self.protected, 409, "mail_protected")
        path = self.path(provider)
        fields = _fields(provider)
        content = "".join(f"{name}={data[field]}\n" for field, name in fields.items())
        raw = (content + "GENERATION=" + secrets.token_hex(16) + "\n").encode("ascii")
        source = self._source(provider, raw)
        with self.lock:
            changed = False
            try:
                with verification.store.transaction() as (db, now):
                    state = overview(db, now)
                    require(state["revision"] == data["revision"], 409, "mail_changed")
                    row = next(r for r in state["channels"] if r["id"] == provider)
                    existing = verification.sources.get(provider)
                    previous = _read(path)
                    if previous is None:
                        # An environment-provided source may be shadowed, never overwritten.
                        require(existing is None or not existing.generation, 409, "mail_changed")
                    else:
                        require(existing and existing.generation and
                                self._source(provider, previous).generation == existing.generation,
                                409, "mail_protected")
                    updated = {**verification.sources, provider: source}
                    publish_sources(db, updated)
                    # Replacing a working credential keeps its route, priority and
                    # limits. First connections remain off until explicitly enabled.
                    db.execute("INSERT INTO mail_preferences VALUES(?,?,?,?,0,0) "
                               "ON CONFLICT(provider) DO UPDATE SET enabled=excluded.enabled,stage=excluded.stage",
                               (provider, row["position"], "ready" if row["active"] else "unknown", row["active"]))
                    _write(path, raw)
                    changed = True
                    require(_read(path) == raw, 503, "mail_save_failed")
            except Exception:
                if changed:
                    if previous is None:
                        path.unlink()
                    else:
                        _write(path, previous)
                raise
            verification.sources = updated
