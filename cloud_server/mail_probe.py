"""One-way admin requests to the credential-owning process on the same Linux host.

Use a private Unix socket, not an HTTP route on the public sync service. No queued
address, database payload, persistent socket file or shared authentication key.
"""
import asyncio
import json
import os
import socket
import struct
import sys
from contextlib import asynccontextmanager

from starlette.concurrency import run_in_threadpool

from .mail import mailbox
from .mail_channels import NAMES
from .store import Problem, require


def _address(path):
    require(sys.platform.startswith("linux"), 503, "mail_test_offline")
    st = path.stat()
    return b"\0verba-mail-" + f"{os.geteuid()}-{st.st_dev}-{st.st_ino}".encode()


def _check_peer(writer):
    # Verify the local OS user on BOTH ends before exchanging any payload.
    sock = writer.get_extra_info("socket")
    creds = sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize("iII"))
    require(struct.unpack("iII", creds)[1] == os.geteuid(), 403, "mail_test_offline")


def validate(data):
    require(isinstance(data, dict) and set(data) == {"id", "email", "revision"})
    require(isinstance(data["id"], str) and data["id"] in NAMES)
    require(isinstance(data["revision"], str) and len(data["revision"]) == 64)
    return data["id"], mailbox(data["email"]), data["revision"]


def lifespan(verification):
    async def receive(reader, writer):
        try:
            _check_peer(writer)
            async with asyncio.timeout(3):
                data = json.loads(await reader.readuntil(b"\n"))
            await run_in_threadpool(verification.send_test, *validate(data))
            result = [200, "accepted"]
        except Problem as exc:
            result = [exc.status, exc.code]
        except Exception:
            result = [503, "mail_test_unknown"]
        try:
            writer.write(json.dumps(result).encode() + b"\n")
            await writer.drain()
        except OSError:
            pass
        finally:
            writer.close()

    @asynccontextmanager
    async def run(_app):
        if not sys.platform.startswith("linux") or not any(s.probe for s in verification.probes.values()):
            yield
            return
        server = await asyncio.start_unix_server(receive, _address(verification.store.path), limit=1024)
        async with server:
            yield

    return run


async def request_test(path, provider, email, revision):
    try:
        async with asyncio.timeout(2):
            reader, writer = await asyncio.open_unix_connection(_address(path), limit=256)
    except OSError:
        raise Problem(503, "mail_test_offline") from None
    try:
        _check_peer(writer)
        body = {"id": provider, "email": email, "revision": revision}
        async with asyncio.timeout(12):
            writer.write(json.dumps(body).encode() + b"\n")
            await writer.drain()
            status, code = json.loads(await reader.readuntil(b"\n"))
        require(status == 200 and code == "accepted", status, code)
    except (OSError, ValueError, asyncio.IncompleteReadError, asyncio.LimitOverrunError):
        raise Problem(503, "mail_test_unknown") from None
    finally:
        writer.close()
    return {"accepted": True, "id": provider}
