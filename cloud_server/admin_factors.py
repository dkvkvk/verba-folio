"""Optional second way into the single-owner console. Only WebAuthn can enrol it."""
import base64
import io
import json
import os
import re
import secrets
import tempfile
import threading
from pathlib import Path
from urllib.parse import urlsplit

import qrcode
from argon2 import PasswordHasher
from argon2.exceptions import VerificationError
from cryptography.hazmat.primitives.hashes import SHA1
from cryptography.hazmat.primitives.twofactor import InvalidToken
from cryptography.hazmat.primitives.twofactor.totp import TOTP
from qrcode.image.svg import SvgPathFillImage

from .store import Problem, digest, require, token


def authenticator(secret):
    return TOTP(base64.b32decode(secret), 6, SHA1(), 30)


def verify(secret, pin, now, last):
    require(isinstance(pin, str) and re.fullmatch("[0-9]{6}", pin), 400, "invalid_pin")
    otp = authenticator(secret)
    for step in (now // 30, now // 30 - 1, now // 30 + 1):
        if step <= last:
            continue
        try:
            otp.verify(pin.encode("ascii"), step * 30)
            return step
        except InvalidToken:
            pass
    raise Problem(400, "invalid_pin")


class AdminFactors:
    def __init__(self, key_file, origin, clock):
        self.key = Path(key_file)
        self.path = self.key.with_name(self.key.name + ".admin-auth")
        self.origin, self.clock = origin, clock
        self.hasher = PasswordHasher(parallelism=1)
        self.lock = threading.Lock()
        self.enrolments, self.tickets = {}, {}

    def _owner(self):
        return digest(self.origin + ":" + digest(self.key.read_bytes()))

    def _read(self):
        if self.path.is_symlink() or (os.name == "posix" and self.path.stat().st_mode & 0o077):
            raise OSError("Use a private factor file")
        try:
            data = json.loads(self.path.read_bytes())
            require(data["owner"] == self._owner(), 403, "owner_changed")
            return data
        except (KeyError, ValueError, TypeError):
            raise OSError("Unreadable factor file") from None

    def _save(self, data):
        with tempfile.NamedTemporaryFile(mode="w", dir=self.path.parent, delete=False) as f:
            try:
                json.dump(data, f)
                f.flush()
                os.fsync(f.fileno())
            except Exception:
                f.close()
                Path(f.name).unlink(missing_ok=True)
                raise
        try:
            os.replace(f.name, self.path)
        finally:
            Path(f.name).unlink(missing_ok=True)

    def enabled(self):
        return self.path.exists()

    def begin_setup(self, session, password):
        require(isinstance(password, str) and 12 <= len(password) <= 128 and password.strip()
                and not re.search("[\ud800-\udfff]", password), 400, "admin_password")
        with self.lock:
            require(not self.enabled(), 409, "already_enabled")
            secret = base64.b32encode(secrets.token_bytes(20)).decode("ascii")
            uri = authenticator(secret).get_provisioning_uri(urlsplit(self.origin).hostname, "Verba Folio")
            bitmap = io.BytesIO()
            qrcode.make(uri, image_factory=SvgPathFillImage, box_size=5).save(bitmap)
            self.enrolments = {session: [self.clock() + 300, 5, dict(
                owner=self._owner(), password=self.hasher.hash(password), secret=secret)]}
            return dict(secret=secret, qr=base64.b64encode(bitmap.getvalue()).decode("ascii"))

    def _try_once(self, pending, key):
        entry = pending.get(key)
        require(entry and entry[0] > self.clock() and entry[1] > 0, 400, "expired_challenge")
        entry[1] -= 1
        return entry[2]

    def confirm(self, session, pin):
        with self.lock:
            require(not self.enabled(), 409, "already_enabled")
            data = self._try_once(self.enrolments, session)
            require(data["owner"] == self._owner(), 403, "owner_changed")
            data["last"] = verify(data["secret"], pin, int(self.clock()), -1)
            self._save(data)
            self.enrolments.clear()

    def password(self, password):
        require(isinstance(password, str) and 1 <= len(password) <= 128 and
                not re.search("[\ud800-\udfff]", password), 400, "invalid_login")
        with self.lock:
            require(self.enabled(), 401, "invalid_login")
            data = self._read()
            try:
                self.hasher.verify(data["password"], password)
            except (VerificationError, ValueError):
                raise Problem(401, "invalid_login") from None
            now, ticket = self.clock(), token()
            self.tickets = {k: v for k, v in self.tickets.items() if v[0] > now}
            self.tickets[digest(ticket)] = [now + 120, 5, digest(data["password"])]
            return dict(ticket=ticket)

    def finish(self, ticket, pin):
        require(isinstance(ticket, str) and ticket.isascii())
        with self.lock:
            marker = self._try_once(self.tickets, digest(ticket))
            data = self._read()
            require(marker == digest(data["password"]), 400, "expired_challenge")
            data["last"] = verify(data["secret"], pin, int(self.clock()), data["last"])
            self._save(data)
            self.tickets.clear()
