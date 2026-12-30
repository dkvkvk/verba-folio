"""Single-owner WebAuthn enrolment. This file never contains a private key."""
import hmac
import json
import os
import secrets
import tempfile
import time
from pathlib import Path
from urllib.parse import urlsplit

from fido2.server import Fido2Server, reject_cross_origin
from fido2.utils import websafe_decode, websafe_encode
from fido2.webauthn import (AttestedCredentialData, PublicKeyCredentialRpEntity,
                            PublicKeyCredentialUserEntity, ResidentKeyRequirement,
                            UserVerificationRequirement)

from .store import Problem, digest, require, token


def initialize(path, setup_hash, now):
    require(len(setup_hash) == 64 and all(c in "0123456789abcdef" for c in setup_hash))
    with Path(path).open("x", encoding="ascii") as out:
        json.dump(dict(setup=setup_hash, expires=int(now) + 900), out)


class Passkeys:
    def __init__(self, path, origin, clock=time.time):
        self.path = Path(path)
        self.clock = clock
        if self.path.is_symlink() or (os.name == "posix" and self.path.stat().st_mode & 0o077):
            raise ValueError("Use a private credential file (chmod 600)")
        self.server = Fido2Server(PublicKeyCredentialRpEntity(id=urlsplit(origin).hostname, name="Verba Folio 管理台"),
                                  verify_origin=lambda value: value == origin, verify_top_origin=reject_cross_origin)
        self.pending = {}
        self.read()

    def read(self):
        data = json.loads(self.path.read_text(encoding="ascii"))
        if "credential" in data:
            return AttestedCredentialData(websafe_decode(data["credential"])), None
        return None, data

    def begin(self, setup):
        credential, config = self.read()
        now = self.clock()
        self.pending = {k: v for k, v in self.pending.items() if v[0] > now}
        if credential is None:
            require(setup, 409, "setup_required")
            require(isinstance(setup, str) and setup.isascii() and config["expires"] > now and
                    hmac.compare_digest(config["setup"], digest(setup)), 401, "invalid_setup")
            options, state = self.server.register_begin(
                PublicKeyCredentialUserEntity(id=secrets.token_bytes(32), name="管理账号", display_name="素笺研习管理员"),
                resident_key_requirement=ResidentKeyRequirement.REQUIRED,
                user_verification=UserVerificationRequirement.REQUIRED)
            until = min(now + 120, config["expires"])
        else:
            require(not setup, 409, "already_bound")
            options, state = self.server.authenticate_begin(
                credentials=[credential], user_verification=UserVerificationRequirement.REQUIRED)
            until = now + 120
        ticket = token()
        self.pending[ticket] = until, state, config
        return dict(ticket=ticket, register=credential is None, options=dict(options)["publicKey"])

    def finish(self, ticket, response):
        require(isinstance(ticket, str) and isinstance(response, dict))
        item = self.pending.pop(ticket, None)
        require(item and item[0] > self.clock(), 401, "expired_challenge")
        _, state, expected = item
        credential, config = self.read()
        require(expected == config, 401, "expired_challenge")
        try:
            if credential is not None:
                self.server.authenticate_complete(state, [credential], response)
                return
            auth = self.server.register_complete(state, response)
            require(auth.credential_data is not None, 401, "invalid_passkey")
        except (KeyError, ValueError, TypeError, IndexError, OverflowError):
            raise Problem(401, "invalid_passkey") from None
        # One worker, no await between re-reading and replacing the one-use setup hash.
        with tempfile.NamedTemporaryFile(mode="w", dir=self.path.parent, delete=False) as dest:
            json.dump({"credential": websafe_encode(auth.credential_data)}, dest)
            dest.flush()
            os.fsync(dest.fileno())
        try:
            os.replace(dest.name, self.path)
        finally:
            Path(dest.name).unlink(missing_ok=True)
        self.pending.clear()
