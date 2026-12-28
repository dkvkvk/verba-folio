"""Use the actual CLI, never a user's database, keys, or listening ports."""
import json
from contextlib import contextmanager
from pathlib import Path
import secrets
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
import unittest

import httpx

from .test_api import auth, wire


def command(database, *args):
    return [sys.executable, "-B", "-m", "cloud_server", "--db", str(database), *map(str, args)]


def run(database, *args):
    result = subprocess.run(command(database, *args), stdout=subprocess.PIPE, text=True, timeout=30, check=True)
    return result.stdout.strip()


@contextmanager
def serve(database):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    proc = subprocess.Popen(command(database, "serve", "--port", port),
                            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    try:
        with httpx.Client(base_url=f"http://127.0.0.1:{port}", trust_env=False, timeout=5) as api:
            for _ in range(200):
                if proc.poll() is not None:
                    raise RuntimeError("Test service exited")
                try:
                    if api.get("/health").json() == {"ok": True}:
                        break
                except httpx.ConnectError:
                    time.sleep(.05)
            else:
                raise RuntimeError("Test service did not become ready")
            yield api
    finally:
        if proc.poll() is None:
            proc.terminate()
        try:
            proc.communicate(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.communicate()
            raise


class Lifecycle(unittest.TestCase):
    def test_restart_online_backup_restore_and_reauthorization(self):
        with TemporaryDirectory() as temp:
            folder = Path(temp)
            db, backup, restored = [folder / f"{name}.sqlite" for name in ("active", "snapshot", "new")]
            invite = run(db, "invite")
            config = {"username": "study", "password": secrets.token_urlsafe(24), "name": "web"}
            body = wire()
            with serve(db) as api:
                grant = api.post("/v1/accounts/register", json=dict(config, code=invite)).json()
                response = api.put("/v1/archive", content=body, headers={
                    **auth(grant), "Content-Type": "application/json", "If-None-Match": "*",
                    "Idempotency-Key": secrets.token_hex(16)})
                self.assertEqual(response.status_code, 200)
                tag = response.headers["ETag"]
                run(db, "backup", backup)
            for _ in range(2):
                with serve(db) as api:
                    result = api.get("/v1/archive", headers=auth(grant))
                    self.assertEqual(result.content, body)
                    self.assertEqual(result.headers["ETag"], tag)
                    self.assertEqual(api.post("/v1/accounts/login", json=config).status_code, 200)
            run(restored, "restore", backup)
            self.assertEqual(json.loads(run(restored, "stats"))["archives"][0]["head"], 1)
            with serve(restored) as api:
                self.assertEqual(api.get("/v1/archive", headers=auth(grant)).status_code, 401)
                self.assertEqual(api.post("/v1/session/refresh", json={"refresh": grant["refresh"]}).status_code, 401)
                self.assertEqual(api.put("/v1/archive", content=wire(), headers={
                    **auth(grant), "Content-Type": "application/json", "If-Match": tag,
                    "Idempotency-Key": secrets.token_hex(16)}).status_code, 401)
                self.assertEqual(api.post("/v1/accounts/login", json=config).status_code, 401)
                recovery = run(restored, "recover", grant["archive"])
                renewed = api.post("/v1/accounts/register", json=dict(config, code=recovery)).json()
                result = api.get("/v1/archive", headers=auth(renewed))
                self.assertNotEqual(result.headers["ETag"], tag)
                self.assertEqual(result.content, body)
                self.assertEqual(api.put("/v1/archive", content=wire(), headers={
                    **auth(renewed), "Content-Type": "application/json", "If-Match": tag,
                    "Idempotency-Key": secrets.token_hex(16)}).status_code, 412)
                self.assertEqual(api.get("/v1/archive", headers=auth(renewed)).content, body)
                self.assertEqual(len(api.get("/v1/versions", headers=auth(renewed)).json()["versions"]), 1)
            # Returning to an untouched copy for a dry run must not change either file.
            with serve(db) as api:
                self.assertEqual(api.get("/v1/archive", headers=auth(grant)).content, body)
