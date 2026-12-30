"""Transport contract for the separate, opt-in sync service. No study data models here."""
import asyncio
import base64
import binascii
import json
import sqlite3
import time
from collections import OrderedDict
from urllib.parse import urlsplit

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, Response
from starlette.concurrency import run_in_threadpool
from starlette.middleware.cors import CORSMiddleware
from starlette.requests import ClientDisconnect

from . import mail_probe
from .store import REFRESH_TTL, Problem, Store, digest, require, username
from .mail import Verification, internal_key_from_env, mailbox

LIMIT = 9 * 1024 * 1024
INTERNAL_MAIL_LIMIT = 14 * 1024 * 1024
META = 8192
EXPOSE = ["ETag", "Retry-After", "X-Archive-State"]
ALLOWED = ["Authorization", "Content-Type", "If-Match", "If-None-Match", "Idempotency-Key", "X-Verba-Web",
           "X-Verba-Key-Id"]


def unpack(raw):
    def unique(items):
        obj = dict(items)
        require(len(items) == len(obj))
        return obj
    try:
        obj = json.loads(raw.decode("utf8"), object_pairs_hook=unique)
    except (UnicodeError, ValueError, RecursionError):
        raise Problem(400, "invalid_json") from None
    require(isinstance(obj, dict))
    return obj


def envelope(raw):
    data = unpack(raw)
    constants = {"format": "verba-folio-encrypted-1", "version": 1, "cipher": "AES-256-GCM",
                 "kdf": "PBKDF2-SHA256", "iterations": 210000}
    require(set(data) == constants.keys() | {"salt", "iv", "ciphertext"}, 422, "encrypted_only")
    for key, value in constants.items():
        require(type(data[key]) is type(value) and data[key] == value, 422, "invalid_envelope")
    for key, length in (("salt", 16), ("iv", 12), ("ciphertext", None)):
        text = data[key]
        require(isinstance(text, str) and len(text) % 4 == 0, 422, "invalid_encoding")
        try:
            decoded = base64.b64decode(text, validate=True)
        except (ValueError, binascii.Error):
            raise Problem(422, "invalid_encoding") from None
        require((len(decoded) == length if length else len(decoded) > 16)
                and base64.b64encode(decoded).decode("ascii") == text, 422, "invalid_encoding")


async def read_body(req, limit=META):
    require(req.headers.get("content-type", "").split(";")[0].strip().lower() == "application/json"
            and not req.headers.get("content-encoding"), 415, "json_required")
    declared = req.headers.get("content-length")
    if declared is not None:
        require(declared.isascii() and declared.isdigit() and len(declared) <= 12)
        require(int(declared) <= limit, 413, "too_large")
    body = bytearray()
    try:
        async with asyncio.timeout(45):
            async for chunk in req.stream():
                require(len(body) + len(chunk) <= limit, 413, "too_large")
                body.extend(chunk)
    except (TimeoutError, ClientDisconnect):
        raise Problem(408, "incomplete_request") from None
    if declared is not None:
        require(len(body) == int(declared))
    return bytes(body)


def bearer(req):
    auth = req.headers.get("authorization", "")
    require(auth.startswith("Bearer "), 401, "sign_in_again")
    return auth[7:]


def origin(value):
    p = urlsplit(value)
    require(p.hostname and not p.username and not p.password and value == f"{p.scheme}://{p.netloc}"
            and (p.scheme == "https" or (p.scheme == "http" and p.hostname in ("localhost", "127.0.0.1", "::1"))))
    return value


class RateLimit:
    """Fixed-memory counters for a single loopback process; never trust forwarded headers."""
    def __init__(self, count=60):
        self.count = count
        self.counts = OrderedDict()

    def admit(self, key):
        tick = int(time.monotonic() // 60)
        last, n = self.counts.pop(key, (tick, 0))
        n = n + 1 if tick == last else 1
        self.counts[key] = (tick, n)
        if len(self.counts) > 2048:
            self.counts.popitem(last=False)
        return n <= self.count


def error(status, code):
    return JSONResponse({"error": code}, status_code=status,
                        headers={"Retry-After": "60"} if status == 429 else None)


def app_for(store: Store, origins=(), *, auth_rate=60, mail_sender=None, mail_connections=None,
            internal_mail_key=None):
    if internal_mail_key is None:
        internal_mail_key = internal_key_from_env()
    verification = Verification(store, mail_sender, mail_connections, internal_key=internal_mail_key)
    allowed = [origin(value) for value in origins]
    api = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, redirect_slashes=False,
                  lifespan=mail_probe.lifespan(verification))
    limiter = RateLimit(auth_rate)
    accounts = RateLimit(10)
    internal_failures = RateLimit(20)
    hashing = asyncio.Semaphore(1)
    uploads = asyncio.Semaphore(1)

    @api.exception_handler(Problem)
    async def problem(_, exc):
        return error(exc.status, exc.code)

    @api.middleware("http")
    async def guard(request: Request, call_next):
        headers = request.headers
        path = request.url.path
        result = None
        if any(len(headers.getlist(name)) > 1 for name in ALLOWED + ["Origin", "Content-Length", "X-Verba-Mail-Key"]):
            result = error(400, "duplicate_header")
        elif "origin" in headers and headers["origin"] not in allowed:
            result = error(403, "origin_denied")
        elif path.startswith(("/v1/pairings", "/v1/accounts/", "/v1/session/")) and request.method == "POST":
            if not limiter.admit(request.client.host if request.client else "local"):
                result = error(429, "slow_down")
        if result is None:
            try:
                result = await call_next(request)
            except (sqlite3.Error, OSError):
                result = error(503, "storage_unavailable")
        result.headers["Cache-Control"] = "no-store"
        result.headers["X-Content-Type-Options"] = "nosniff"
        return result

    @api.get("/health")
    def health():
        return {"ok": True}

    @api.get("/v1/accounts/registration")
    def registration():
        return {"email_required": verification.required}

    def authorize_internal(req: Request):
        try:
            return verification.verify_internal_key(req.headers.get("x-verba-mail-key"))
        except Problem as exc:
            if exc.status == 401 and not internal_failures.admit(req.client.host if req.client else "local"):
                raise Problem(429, "slow_down") from None
            raise

    @api.get("/v1/internal/mail-status")
    async def internal_mail_status(req: Request):
        client = await run_in_threadpool(authorize_internal, req)
        return await run_in_threadpool(verification.internal_status, client)

    @api.post("/v1/internal/mail-send")
    async def internal_mail_send(req: Request):
        client = await run_in_threadpool(authorize_internal, req)
        data = unpack(await read_body(req, INTERNAL_MAIL_LIMIT))
        return await run_in_threadpool(verification.send_internal, data, client)

    @api.post("/v1/accounts/{action}")
    async def account(action: str, req: Request):
        data = unpack(await read_body(req))
        if action == "email-code":
            require(set(data) == {"code", "email"} and "authorization" not in req.headers)
            await run_in_threadpool(verification.issue, data["code"], data["email"])
            return {"ok": True}
        if action == "delete":
            require(set(data) == {"password"})
            browser = browser_key(req) if "x-verba-web" in req.headers else None
            async with hashing:
                await run_in_threadpool(store.delete_account, bearer(req), data["password"])
            result = JSONResponse({"ok": True})
            if browser:
                result.delete_cookie(browser[0], httponly=True, secure=browser[1], samesite="strict", path="/")
            return result
        require(action in ("register", "login") and "authorization" not in req.headers)
        keys = {"username", "password", "name"}
        verified = None
        if action == "register":
            keys.add("code")
            require(isinstance(data.get("code"), str))
            if verification.required and not data["code"].startswith("recover-"):
                keys.update(("email", "email_code"))
                require(set(data) == keys, 400, "email_required")
                verified = await run_in_threadpool(verification.check, data["code"], data["email"], data["email_code"])
        require(set(data) == keys)
        handle = data["username"]
        user = mailbox(handle) if action == "login" and isinstance(handle, str) and "@" in handle else username(handle)
        require(accounts.admit(digest(user)), 429, "slow_down")
        async with hashing:
            return await run_in_threadpool(store.account, user, data["password"], data["name"], data.get("code"), verified)

    @api.post("/v1/pairings")
    async def pairings(req: Request):
        data = unpack(await read_body(req))
        if "authorization" in req.headers:
            require(not data)
            return await run_in_threadpool(store.pair, bearer(req))
        require(set(data) == {"code", "name"})
        return await run_in_threadpool(store.join, data["code"], data["name"])

    @api.post("/v1/pairings/{action}")
    async def pairing_action(action: str, req: Request):
        data = unpack(await read_body(req))
        if action == "claim":
            require(set(data) == {"code", "name"})
            return await run_in_threadpool(store.claim, data["code"], data["name"])
        if action == "approve":
            require(set(data) == {"id"} and isinstance(data["id"], str))
            await run_in_threadpool(store.approve, bearer(req), data["id"])
            return {"ok": True}
        require(action == "complete" and set(data) == {"ticket"})
        return await run_in_threadpool(store.complete, data["ticket"])

    @api.post("/v1/session/refresh")
    async def refresh(req: Request):
        data = unpack(await read_body(req))
        require(set(data) == {"refresh"})
        return await run_in_threadpool(store.refresh, data["refresh"])

    def browser_key(req):
        # Browser credentials are only accepted on this dedicated POST from a configured origin.
        client = req.headers.get("origin", "")
        require(client in allowed and req.headers.get("x-verba-web") == "1", 403, "origin_denied")
        secure = req.url.scheme == "https" or client.startswith("https://")
        if not secure:
            require(req.url.hostname in ("127.0.0.1", "localhost", "::1"), 403, "local_only")
        return ("__Host-verba-" if secure else "verba-local-") + digest(client)[:16], secure

    @api.post("/v1/session/browser")
    async def browser_session(req: Request):
        key, secure = browser_key(req)
        data = unpack(await read_body(req))
        require(set(data) in (set(), {"refresh"}, {"device"}))
        if "device" in data:
            require(isinstance(data["device"], str) and len(data["device"]) == 32)
        secret = data.get("refresh", req.cookies.get(key))
        retry = req.headers.get("idempotency-key") if "refresh" not in data else None
        session = await run_in_threadpool(store.refresh, secret, data.get("device"), retry)
        cookie = session.pop("refresh")
        result = JSONResponse(session)
        result.set_cookie(key, cookie, max_age=REFRESH_TTL, httponly=True, secure=secure, samesite="strict", path="/")
        return result

    @api.delete("/v1/session")
    def logout(req: Request):
        browser = browser_key(req) if "x-verba-web" in req.headers else None
        store.revoke(bearer(req))
        result = JSONResponse({"ok": True})
        if browser:
            result.delete_cookie(browser[0], httponly=True, secure=browser[1], samesite="strict", path="/")
        return result

    @api.get("/v1/devices")
    def devices(req: Request):
        return store.devices(bearer(req))

    @api.delete("/v1/devices/{key}")
    def revoke(key: str, req: Request):
        store.revoke(bearer(req), key)
        return {"ok": True}

    def read(req, version=None):
        data = store.read(bearer(req), version, req.headers.get("if-none-match"))
        if data is None:
            return Response(status_code=204, headers={"X-Archive-State": "empty"})
        tag, content = data
        if content is None:
            return Response(status_code=304, headers={"ETag": tag})
        return Response(content, headers={"ETag": tag}, media_type="application/json")

    @api.get("/v1/archive")
    def archive(req: Request):
        return read(req)

    @api.get("/v1/archive/key")
    def sync_key(req: Request):
        return store.sync_key(bearer(req))

    @api.get("/v1/versions")
    def versions(req: Request, before: int = 2**63 - 1, limit: int = 10):
        require(0 < before < 2**63 and 0 < limit <= 10)
        return store.versions(bearer(req), before, limit)

    @api.get("/v1/versions/{version}")
    def version(version: int, req: Request):
        require(0 < version < 2**63)
        return read(req, version)

    @api.put("/v1/archive")
    async def save(req: Request):
        secret = bearer(req)

        def preflight():
            with store.authorized(secret) as (_, _, archive, _):
                return archive

        account = await run_in_threadpool(preflight)
        require(limiter.admit(("write", account)), 429, "slow_down")
        try:
            await asyncio.wait_for(uploads.acquire(), 4)
        except TimeoutError:
            raise Problem(429, "busy") from None
        try:
            raw = await read_body(req, LIMIT)
            await run_in_threadpool(envelope, raw)
            etag, number = await run_in_threadpool(store.write, secret, raw, req.headers.get("idempotency-key"),
                                                  req.headers.get("if-match"), req.headers.get("if-none-match"),
                                                  req.headers.get("x-verba-key-id"))
            return JSONResponse({"version": number}, headers={"ETag": etag})
        finally:
            uploads.release()

    api.add_middleware(CORSMiddleware, allow_origins=allowed, allow_credentials=True, allow_methods=["GET", "PUT", "POST", "DELETE"],
                       allow_headers=ALLOWED, expose_headers=EXPOSE, max_age=300)
    return api
