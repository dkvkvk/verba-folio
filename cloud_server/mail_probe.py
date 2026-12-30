"""Authenticated admin requests to the credential-owning process on the same Linux host.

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
from .mail_connections import validate as validate_connection
from .mail_channels import NAMES
from .store import Problem, require


def _address(path):
    require(sys.platform.startswith("linux"), 503, "mail_test_offline")
    st = path.stat()
    return b"\0verba-mail-" + f"{os.geteuid()}-{st.st_dev}-{st.st_ino}".encode()


def _peer_uid(sock):
    creds = sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize("iII"))
    return struct.unpack("iII", creds)[1]


def _check_peer(writer):
    # A root-emulating sandbox may translate geteuid() but not SO_PEERCRED.
    # Compare kernel identities on both ends, before sending or reading any data.
    local, other = socket.socketpair(socket.AF_UNIX, socket.SOCK_STREAM)
    with local, other:
        own_uid = _peer_uid(local)
    require(_peer_uid(writer.get_extra_info("socket")) == own_uid, 403, "mail_test_offline")


def validate(data):
    require(isinstance(data, dict) and set(data) == {"id", "email", "revision"})
    require(isinstance(data["id"], str) and data["id"] in NAMES)
    require(isinstance(data["revision"], str) and len(data["revision"]) == 64)
    return data["id"], mailbox(data["email"]), data["revision"]


def lifespan(verification):
    async def receive(reader, writer):
        saving = False
        try:
            _check_peer(writer)
            async with asyncio.timeout(3):
                payload = json.loads(await reader.readuntil(b"\n"))
            if payload.get("action") == "connect":
                saving = True
                require(verification.connections is not None, 403, "mail_protected")
                await run_in_threadpool(verification.connections.save, verification, payload["data"])
                result = [200, "saved"]
            else:
                require(payload.get("action") == "test")
                await run_in_threadpool(verification.send_test, *validate(payload["data"]))
                result = [200, "accepted"]
        except Problem as exc:
            result = [exc.status, exc.code]
        except Exception:
            result = [503, "mail_save_failed" if saving else "mail_test_unknown"]
        try:
            writer.write(json.dumps(result).encode() + b"\n")
            await writer.drain()
        except OSError:
            pass
        finally:
            writer.close()

    @asynccontextmanager
    async def run(_app):
        if not sys.platform.startswith("linux") or (
                verification.connections is None and not any(s.probe for s in verification.sources.values())):
            yield
            return
        server = await asyncio.start_unix_server(receive, _address(verification.store.path), limit=12288)
        async with server:
            yield

    return run


async def _request(path, action, data):
    failure = "mail_save_failed" if action == "connect" else "mail_test_unknown"
    try:
        async with asyncio.timeout(2):
            reader, writer = await asyncio.open_unix_connection(_address(path), limit=256)
    except OSError:
        raise Problem(503, "mail_test_offline") from None
    try:
        _check_peer(writer)
        body = {"action": action, "data": data}
        async with asyncio.timeout(12):
            writer.write(json.dumps(body).encode() + b"\n")
            await writer.drain()
            status, code = json.loads(await reader.readuntil(b"\n"))
        require(status == 200, status, code)
        require(code == ("saved" if action == "connect" else "accepted"), 503, failure)
    except (OSError, ValueError, asyncio.IncompleteReadError, asyncio.LimitOverrunError):
        raise Problem(503, failure) from None
    finally:
        writer.close()


async def request_test(path, provider, email, revision):
    await _request(path, "test", {"id": provider, "email": email, "revision": revision})
    return {"accepted": True, "id": provider}


async def connect(path, data):
    validate_connection(data)
    await _request(path, "connect", data)
