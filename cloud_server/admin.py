"""Independent loopback-only admin service. Never mount on the public sync API."""
import argparse
import os
import re
import sqlite3
import time
from contextlib import closing, contextmanager
from pathlib import Path
from urllib.parse import urlsplit

import uvicorn
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, Response
from starlette.concurrency import run_in_threadpool

from . import mail_channels, mail_probe
from .api import RateLimit, error, origin, read_body, unpack
from .admin_factors import AdminFactors
from .passkeys import Passkeys, initialize
from .store import Problem, digest, issue_invite, require, token

TTL = 1200
UI = Path(__file__).with_name("admin_ui")


class AdminStore:
    """Use existing tables only. A wrong path must never create a database."""
    def __init__(self, path, clock=time.time):
        self.path = Path(path).resolve(strict=True)
        self.clock = clock
        with self.transaction() as (db, _):
            for query in ("SELECT username,archive FROM accounts", "SELECT id FROM archives",
                          "SELECT hash,expires FROM invites", "SELECT archive,version,ts,length(body) FROM versions"):
                db.execute(query + " LIMIT 0")

    @contextmanager
    def transaction(self, write=False):
        uri = self.path.as_uri() + ("?mode=rw" if write else "?mode=ro")
        with closing(sqlite3.connect(uri, uri=True, timeout=4)) as db, db:
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA foreign_keys=ON")
            db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
            yield db, int(self.clock())

    @staticmethod
    def has_notes(db):
        return db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='invite_notes'").fetchone()

    def create(self, count, lifetime, note=""):
        with self.transaction(True) as (db, now):
            require(not note or self.has_notes(db), 503, "notes_unavailable")
            items = []
            for _ in range(count):
                code, expires = issue_invite(db, now, lifetime)
                key = digest(code)
                if note:
                    db.execute("INSERT INTO invite_notes(hash,note) VALUES(?,?)", (key, note))
                items.append(dict(code=code, id=key[:16], expires=expires))
            return {"items": items}

    def revoke(self, key):
        require(isinstance(key, str) and re.fullmatch("[0-9a-f]{16}", key))
        with self.transaction(True) as (db, now):
            removed = db.execute("DELETE FROM invites WHERE substr(hash,1,16)=? AND expires>?", (key, now))
            require(removed.rowcount == 1, 409, "invite_unavailable")

    def mail(self, data=None):
        with self.transaction(write=data is not None) as (db, now):
            if data is None:
                return mail_channels.overview(db, now)
            return mail_channels.update(db, now, data)

    def activity(self, filters):
        with self.transaction() as (db, now):
            return mail_channels.activity(db, now, filters)

    def mail_client(self, action, data):
        handlers = {
            "create": mail_channels.create_client,
            "update": mail_channels.update_client,
            "rotate": mail_channels.rotate_client,
            "delete": mail_channels.delete_client,
        }
        with self.transaction(write=True) as (db, now):
            return handlers[action](db, now, data)

    def overview(self, query, page):
        with self.transaction() as (db, now):
            total = db.execute("SELECT count(*) FROM accounts").fetchone()[0]
            archives = db.execute("SELECT count(*) FROM archives").fetchone()[0]
            retained, size = db.execute("SELECT count(*),coalesce(sum(length(body)),0) FROM versions").fetchone()
            match = db.execute("SELECT count(*) FROM accounts WHERE instr(username,?)", (query,)).fetchone()[0]
            page = min(page, max(1, (match + 19) // 20))
            users = db.execute("""
                SELECT a.username, count(v.version) AS versions, max(v.ts) AS updated,
                       coalesce(sum(length(v.body)),0) AS bytes
                FROM (SELECT username,archive FROM accounts WHERE instr(username,?)
                      ORDER BY username LIMIT 20 OFFSET ?) AS a
                LEFT JOIN versions v ON v.archive=a.archive GROUP BY a.username ORDER BY a.username
            """, (query, (page - 1) * 20))
            notes = self.has_notes(db)
            fields = ",n.note" if notes else ""
            join = "LEFT JOIN invite_notes n ON n.hash=i.hash" if notes else ""
            invites = db.execute(f"SELECT substr(i.hash,1,16) AS id, i.expires{fields} FROM invites i {join} "
                                 "WHERE i.expires>? ORDER BY i.expires DESC, i.rowid DESC", (now,))
            return dict(total=total, archives=archives, versions=retained, bytes=size,
                        database=self.path.stat().st_size, match=match, page=page,
                        users=list(map(dict, users)), now=now,
                        invites=[{k: v for k, v in dict(item).items() if v is not None} for item in invites])


def admin_for(store, public_origin, key_file, *, clock=time.time):
    target = urlsplit(origin(public_origin))
    require(target.hostname.rstrip(".") not in {"red2blue.xyz", "rfid.red2blue.xyz", "sensor.red2blue.xyz",
                                               "control.red2blue.xyz", "dkvkvk.github.io"})
    api_host = target.hostname[6:] if target.hostname.startswith("admin.") else target.netloc
    mail_endpoint = f"{target.scheme}://{api_host}/v1/internal/mail-send"
    mail_status_endpoint = f"{target.scheme}://{api_host}/v1/internal/mail-status"
    secure = target.scheme == "https"
    cookie = "__Host-vf-admin" if secure else "vf-local-admin"
    api = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, redirect_slashes=False)
    sessions = {}
    attempts, creation, mail_edits = RateLimit(6), RateLimit(20), RateLimit(24)
    test_sends = RateLimit(6)
    mail_writes = RateLimit(5)
    keys = Passkeys(key_file, public_origin, clock)
    factors = AdminFactors(key_file, public_origin, clock)

    @api.exception_handler(Problem)
    async def problem(_, exc):
        return error(exc.status, exc.code)

    @api.middleware("http")
    async def guard(req: Request, call_next):
        headers = req.headers
        if (headers.getlist("host") != [target.netloc] or
                any(len(headers.getlist(k)) > 1 for k in ("origin", "cookie", "content-type", "content-length")) or
                ("origin" in headers and headers["origin"] != public_origin) or
                (req.method == "POST" and headers.get("origin") != public_origin)):
            response = error(403, "origin_denied")
        else:
            try:
                response = await call_next(req)
            except (OSError, sqlite3.Error):
                response = error(503, "storage_unavailable")
        response.headers.update({
            "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY",
            "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; "
                                       "img-src data:; connect-src 'self'; frame-ancestors 'none'; "
                                       "base-uri 'none'; form-action 'none'"
        })
        return response

    @api.get("/")
    def index():
        return Response((UI / "index.html").read_bytes(), media_type="text/html")

    @api.get("/admin.css")
    def css():
        return Response((UI / "admin.css").read_bytes(), media_type="text/css")

    @api.get("/admin.js")
    def js():
        return Response((UI / "admin.js").read_bytes(), media_type="text/javascript")

    def session(req):
        key = digest(req.cookies.get(cookie, ""))
        require(sessions.get(key, 0) > clock(), 401, "login_required")
        return key

    @api.post("/api/begin")
    async def begin(req: Request):
        data = unpack(await read_body(req, 1024))
        require(set(data) <= {"setup"})
        require(attempts.admit("begin"), 429, "slow_down")
        return keys.begin(data.get("setup"))

    @api.post("/api/login")
    async def login(req: Request):
        data = unpack(await read_body(req, 32768))
        require(set(data) == {"ticket", "credential"})
        require(attempts.admit("finish"), 429, "slow_down")
        keys.finish(data["ticket"], data["credential"])
        return grant(req)

    def grant(req):
        for key in list(sessions):
            if sessions[key] <= clock():
                del sessions[key]
        sessions.pop(digest(req.cookies.get(cookie, "")), None)
        value = token()
        sessions[digest(value)] = int(clock()) + TTL
        response = JSONResponse({"ok": True})
        response.set_cookie(cookie, value, max_age=TTL, secure=secure, httponly=True, samesite="strict")
        return response

    @api.post("/api/methods")
    async def methods(req: Request):
        require(not unpack(await read_body(req, 1024)))
        return {"password": factors.enabled()}

    @api.post("/api/setup-password")
    async def setup_password(req: Request):
        current = session(req)
        data = unpack(await read_body(req, 32768))
        require(set(data) == {"password", "credential", "ticket"})
        require(attempts.admit("setup"), 429, "slow_down")
        # A valid session alone may never add a login method.
        require(keys.read()[0] is not None, 403, "setup_required")
        keys.finish(data["ticket"], data["credential"])
        result = await run_in_threadpool(factors.begin_setup, current, data["password"])
        session(req)
        return result

    @api.post("/api/confirm-password")
    async def confirm_password(req: Request):
        data = unpack(await read_body(req, 1024))
        require(set(data) == {"pin"})
        await run_in_threadpool(factors.confirm, session(req), data["pin"])
        return {"ok": True}

    @api.post("/api/password")
    async def password(req: Request):
        data = unpack(await read_body(req, 1024))
        require(set(data) == {"password"})
        require(attempts.admit("password"), 429, "slow_down")
        return await run_in_threadpool(factors.password, data["password"])

    @api.post("/api/totp")
    async def totp(req: Request):
        data = unpack(await read_body(req, 1024))
        require(set(data) == {"ticket", "pin"})
        require(attempts.admit("totp"), 429, "slow_down")
        await run_in_threadpool(factors.finish, data["ticket"], data["pin"])
        return grant(req)

    @api.post("/api/logout")
    async def logout(req: Request):
        require(not unpack(await read_body(req, 1024)))
        sessions.pop(digest(req.cookies.get(cookie, "")), None)
        response = JSONResponse({"ok": True})
        response.delete_cookie(cookie, secure=secure, httponly=True, samesite="strict")
        return response

    @api.post("/api/overview")
    async def overview(req: Request):
        data = unpack(await read_body(req, 1024))
        session(req)
        query, page = data.get("query", ""), data.get("page", 1)
        require(isinstance(query, str) and len(query) <= 32 and query.isprintable()
                and type(page) is int and page >= 1)
        result = await run_in_threadpool(store.overview, query.strip().lower(), page)
        result["sessionExpires"] = sessions[session(req)]
        result["passwordEnabled"] = factors.enabled()
        return result

    def with_endpoints(state):
        return {**state, "endpoint": mail_endpoint, "statusEndpoint": mail_status_endpoint}

    @api.post("/api/mail")
    async def mail(req: Request):
        session(req)
        require(unpack(await read_body(req, 1024)) == {})
        return with_endpoints(await run_in_threadpool(store.mail))

    @api.post("/api/mail/activity")
    async def activity(req: Request):
        session(req)
        data = unpack(await read_body(req, 1024))
        return await run_in_threadpool(store.activity, data)

    @api.post("/api/mail/update")
    async def edit_mail(req: Request):
        session(req)
        data = unpack(await read_body(req, 1024))
        require(mail_edits.admit("edit"), 429, "slow_down")
        return with_endpoints(await run_in_threadpool(store.mail, data))

    @api.post("/api/mail/clients/{action}")
    async def manage_mail_client(action: str, req: Request):
        session(req)
        require(action in ("create", "update", "rotate", "delete"), 404, "not_found")
        data = unpack(await read_body(req, 2048))
        require(mail_edits.admit("client"), 429, "slow_down")
        result = await run_in_threadpool(store.mail_client, action, data)
        if action in ("create", "rotate"):
            result["endpoint"] = mail_endpoint
            result["statusEndpoint"] = mail_status_endpoint
            result["mail"] = with_endpoints(result["mail"])
            return result
        return with_endpoints(result)

    @api.post("/api/mail/connect")
    async def connect_mail(req: Request):
        current = session(req)
        require(secure, 403, "secure_required")
        data = unpack(await read_body(req, 12288))
        mail_probe.validate_connection(data)
        require(mail_writes.admit("connect"), 429, "slow_down")
        # The session can expire or be revoked while reading the request body.
        require(session(req) == current, 401, "login_required")
        await mail_probe.connect(store.path, data)
        session(req)
        return with_endpoints(await run_in_threadpool(store.mail))

    @api.post("/api/mail/test")
    async def send_test(req: Request):
        data = unpack(await read_body(req, 1024))
        session(req)
        params = mail_probe.validate(data)
        require(test_sends.admit("test"), 429, "slow_down")
        return await mail_probe.request_test(store.path, *params)

    @api.post("/api/invites")
    async def invite(req: Request):
        data = unpack(await read_body(req, 1024))
        session(req)
        count, lifetime = data.get("count", 1), data.get("lifetime", 3600)
        note = data.get("note", "")
        require(set(data) <= {"count", "lifetime", "note"} and type(count) is int and 1 <= count <= 100
                and type(lifetime) is int and 60 <= lifetime <= 30 * 86400 and lifetime % 60 == 0
                and isinstance(note, str) and len(note) <= 64 and note.isprintable())
        require(creation.admit("create"), 429, "slow_down")
        return await run_in_threadpool(store.create, count, lifetime, note.strip())

    @api.post("/api/invites/revoke")
    async def revoke(req: Request):
        data = unpack(await read_body(req, 1024))
        session(req)
        require(set(data) == {"id"})
        await run_in_threadpool(store.revoke, data["id"])
        return {"ok": True}

    return api


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--key-file", required=True, type=Path)
    actions = parser.add_subparsers(dest="action", required=True)
    actions.add_parser("init").add_argument("--setup-hash", required=True)
    start = actions.add_parser("serve")
    start.add_argument("--db", type=Path, required=True)
    start.add_argument("--origin", required=True)
    start.add_argument("--port", type=int, default=8788)
    args = parser.parse_args()
    os.umask(0o077)
    if args.action == "init":
        initialize(args.key_file, args.setup_hash, time.time())
        return
    app = admin_for(AdminStore(args.db), args.origin, args.key_file)
    uvicorn.run(app, host="127.0.0.1", port=args.port, proxy_headers=False,
                access_log=False, limit_concurrency=16, ws="none")


if __name__ == "__main__":
    main()
