"""Single-node store. Device grants, receipts and immutable revisions share one transaction."""
import hashlib
import hmac
import os
import re
import secrets
import sqlite3
import time
from contextlib import closing, contextmanager
from pathlib import Path

from argon2 import PasswordHasher
from argon2.exceptions import VerificationError

ACCESS_TTL, REFRESH_TTL, PAIR_TTL = 900, 30 * 86400, 300
HISTORY = 10
SCHEMA = """
CREATE TABLE IF NOT EXISTS archives(
    id TEXT PRIMARY KEY, recovery TEXT UNIQUE NOT NULL, head INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS invites(hash TEXT PRIMARY KEY, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS invite_notes(
    hash TEXT PRIMARY KEY REFERENCES invites(hash) ON DELETE CASCADE, note TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS accounts(
    username TEXT PRIMARY KEY, archive TEXT NOT NULL UNIQUE REFERENCES archives(id), password_hash TEXT);
CREATE TABLE IF NOT EXISTS account_emails(
    email TEXT PRIMARY KEY, archive TEXT NOT NULL UNIQUE REFERENCES accounts(archive) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS registration_policy(email_required INTEGER PRIMARY KEY CHECK(email_required=1));
CREATE TABLE IF NOT EXISTS mail_codes(
    invite TEXT PRIMARY KEY, recipient TEXT NOT NULL, proof BLOB NOT NULL, expires INTEGER, attempts INTEGER);
CREATE TABLE IF NOT EXISTS mail_sends(ts INTEGER NOT NULL, invite TEXT NOT NULL, recipient TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS mail_sources(
    provider TEXT PRIMARY KEY, sender TEXT NOT NULL, daily INTEGER NOT NULL, monthly INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS mail_connections(
    provider TEXT PRIMARY KEY, generation TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS mail_preferences(
    provider TEXT PRIMARY KEY, priority INTEGER NOT NULL, stage TEXT NOT NULL, enabled INTEGER NOT NULL,
    daily INTEGER NOT NULL, monthly INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS mail_delivery(
    ts INTEGER NOT NULL, invite TEXT NOT NULL, provider TEXT NOT NULL, outcome TEXT NOT NULL,
    PRIMARY KEY(ts,invite,provider));
CREATE TABLE IF NOT EXISTS mail_clients(
    id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, key_hash TEXT NOT NULL UNIQUE,
    key_prefix TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
    daily INTEGER NOT NULL DEFAULT 0, monthly INTEGER NOT NULL DEFAULT 0,
    created INTEGER NOT NULL, rotated INTEGER NOT NULL, last_used INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS account_sync(
    archive TEXT PRIMARY KEY REFERENCES accounts(archive) ON DELETE CASCADE, key_id TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS devices(
    id TEXT PRIMARY KEY, archive TEXT NOT NULL REFERENCES archives(id), name TEXT NOT NULL,
    access TEXT UNIQUE, refresh TEXT UNIQUE, access_until INTEGER, refresh_until INTEGER, seen INTEGER);
CREATE TABLE IF NOT EXISTS browser_retries(
    device TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
    request_hash TEXT UNIQUE NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS pairings(
    id TEXT PRIMARY KEY, issuer TEXT NOT NULL REFERENCES devices(id), code TEXT UNIQUE, expires INTEGER,
    ticket TEXT UNIQUE, name TEXT, approved INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS versions(
    archive TEXT REFERENCES archives(id), version INTEGER, etag TEXT NOT NULL, device TEXT NOT NULL,
    ts INTEGER NOT NULL, body BLOB NOT NULL, PRIMARY KEY(archive, version));
CREATE TABLE IF NOT EXISTS receipts(
    archive TEXT, device TEXT, nonce TEXT, digest TEXT NOT NULL, etag TEXT NOT NULL, version INTEGER,
    expires INTEGER NOT NULL, PRIMARY KEY(archive, device, nonce));
CREATE TABLE IF NOT EXISTS events(ts INTEGER NOT NULL, action TEXT, archive TEXT, device TEXT);
"""


class Problem(Exception):
    def __init__(self, status, code):
        super().__init__(code)
        self.status, self.code = status, code


def require(ok, status=400, code="invalid_request"):
    if not ok:
        raise Problem(status, code)


def token():
    return secrets.token_urlsafe(32)


def digest(value):
    return hashlib.sha256(value.encode() if isinstance(value, str) else value).hexdigest()


def uid():
    return secrets.token_hex(16)


def credential(value):
    require(isinstance(value, str) and re.fullmatch(r"[\w-]{12,128}", value, re.ASCII),
            401, "invalid_credential")
    return digest(value)


def device_name(name):
    require(isinstance(name, str) and 1 <= len(name.strip()) <= 48 and name.isprintable())
    return name.strip()


def username(value):
    require(isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_\-\u4e00-\u9fff]{3,32}", value.strip()),
            400, "username_format")
    return value.strip().lower()


def event(db, now, action, archive, device=None):
    db.execute("INSERT INTO events VALUES(?,?,?,?)", (now, action, archive, device))
    db.execute("DELETE FROM events WHERE rowid <= (SELECT max(rowid) FROM events) - 2000")


def issue_invite(db, now, lifetime=3600):
    code = "invite-" + token()
    db.execute("DELETE FROM invites WHERE expires<=?", (now,))
    db.execute("INSERT INTO invites VALUES (?,?)", (digest(code), now + lifetime))
    return code, now + lifetime


class Store:
    def __init__(self, path, *, clock=time.time, capacity=None):
        self.path = Path(path).absolute()
        self.clock = clock
        self.capacity = capacity
        self.hasher = PasswordHasher(parallelism=1)
        self.dummy = self.hasher.hash(token())
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        if not self.path.exists():
            self.path.touch(mode=0o600, exist_ok=True)
        with self.transaction() as (db, _):
            db.executescript(SCHEMA)

    @contextmanager
    def transaction(self, write=True):
        db = sqlite3.connect(self.path, timeout=4)
        db.row_factory = sqlite3.Row
        try:
            with db:
                db.execute("PRAGMA foreign_keys=ON")
                db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
                yield db, int(self.clock())
        finally:
            db.close()

    def invite(self, lifetime=3600):
        with self.transaction() as (db, now):
            return issue_invite(db, now, lifetime)[0]

    def recovery(self, archive):
        code = "recover-" + token()
        with self.transaction() as (db, now):
            require(db.execute("UPDATE archives SET recovery=? WHERE id=?", (digest(code), archive)).rowcount, 404)
            event(db, now, "rotate_recovery", archive)
        return code

    @staticmethod
    def _grant(db, now, archive, name, device=None):
        access, refresh = token(), token()
        if not device:
            require(db.execute("SELECT count(*) FROM devices WHERE archive=? AND access IS NOT NULL "
                               "AND refresh_until>?", (archive, now)).fetchone()[0] < 20, 409, "device_limit")
            device = uid()
            db.execute("INSERT INTO devices(id, archive, name) VALUES(?,?,?)", (device, archive, name))
            event(db, now, "grant", archive, device)
        db.execute("UPDATE devices SET access=?,refresh=?,access_until=?,refresh_until=?,seen=? WHERE id=?",
                   (digest(access), digest(refresh), now + ACCESS_TTL, now + REFRESH_TTL, now, device))
        grant = dict(archive=archive, device=device, access=access, refresh=refresh, expires_in=ACCESS_TTL)
        row = Store._account_sync(db, archive)
        if row:
            grant.update(username=row["username"], sync_mode="account" if not row["head"] or row["key_id"] else "passphrase")
        return grant

    @staticmethod
    def _account_sync(db, archive):
        return db.execute("SELECT username, head, key_id FROM accounts JOIN archives ON archives.id=accounts.archive "
                          "LEFT JOIN account_sync USING(archive) WHERE accounts.archive=?", (archive,)).fetchone()

    @property
    def key_file(self):
        return self.path.with_name(self.path.name + ".sync-key")

    def _account_key(self, db, archive, *, initialize=False, path=None):
        # The SQLite writer lock serializes initialization and the first conditional PUT.
        # Never generate a replacement for a missing key after a managed write.
        path = path or self.key_file
        known = db.execute("SELECT archive,key_id FROM account_sync LIMIT 1").fetchone() if initialize else None
        if initialize and not os.path.lexists(path) and not known:
            with os.fdopen(os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "wb") as stream:
                stream.write(secrets.token_bytes(32))
                stream.flush()
                os.fsync(stream.fileno())
        require(not path.is_symlink() and path.is_file(), 503, "sync_key_unavailable")
        master = path.read_bytes()
        require(len(master) == 32, 503, "sync_key_unavailable")
        def derive(identifier):
            return hmac.digest(master, b"verba-folio/account-sync/v1/" + identifier.encode("ascii"), "sha256").hex()
        # Reject an accidental key swap before a new account can commit under a
        # different master and render the whole snapshot impossible to restore.
        if known:
            require(digest(derive(known["archive"])) == known["key_id"], 503, "sync_key_unavailable")
        return derive(archive)

    def sync_key(self, bearer):
        with self.authorized(bearer) as (db, _, archive, _):
            row = self._account_sync(db, archive)
            require(row and (not row["head"] or row["key_id"]), 409, "passphrase_required")
            key = self._account_key(db, archive, initialize=True)
            require(not row["key_id"] or row["key_id"] == digest(key), 503, "sync_key_unavailable")
            return dict(archive=archive, key=key, key_id=digest(key))

    @staticmethod
    def _revoke(db, now, archive, device):
        require(db.execute("UPDATE devices SET access=NULL, refresh=NULL WHERE archive=? AND id=? "
                           "AND access IS NOT NULL", (archive, device)).rowcount, 404, "unknown_device")
        db.execute("DELETE FROM pairings WHERE issuer=?", (device,))
        db.execute("DELETE FROM browser_retries WHERE device=?", (device,))
        event(db, now, "revoke", archive, device)

    def account(self, user, password, name, code=None, verified=None):
        by_email = code is None and isinstance(user, str) and "@" in user
        if by_email:
            from .mail import mailbox
            user = mailbox(user)
        else:
            user = username(user)
        name = device_name(name)
        require(isinstance(password, str) and 6 <= len(password) <= 128 and password.strip()
                and not re.search("[\ud800-\udfff]", password), 400, "password_length")
        # Expensive work never holds SQLite's writer lock. Recheck inside the grant transaction.
        if code is not None:
            credential(code)
            return self.join(code, name, registration=(user, self.hasher.hash(password)), verified=verified)
        with self.transaction(write=False) as (db, _):
            row = db.execute("SELECT username,archive,password_hash FROM accounts "
                             "LEFT JOIN account_emails USING(archive) WHERE " +
                             ("email=?" if by_email else "username=?"), (user,)).fetchone()
        stored = row["password_hash"] if row else None
        try:
            self.hasher.verify(stored or self.dummy, password)
        except VerificationError:
            raise Problem(401, "invalid_login") from None
        require(stored, 401, "invalid_login")
        updated = self.hasher.hash(password) if self.hasher.check_needs_rehash(stored) else stored
        with self.transaction() as (db, now):
            require(db.execute("UPDATE accounts SET password_hash=? WHERE username=? AND archive=? AND password_hash=?",
                               (updated, row["username"], row["archive"], stored)).rowcount, 401, "invalid_login")
            return self._grant(db, now, row["archive"], name)

    def delete_account(self, bearer, password):
        require(isinstance(password, str) and 1 <= len(password) <= 128
                and not re.search("[\ud800-\udfff]", password), 400, "password_length")
        with self.authorized(bearer) as (db, _, archive, _):
            row = db.execute("SELECT password_hash FROM accounts WHERE archive=?", (archive,)).fetchone()
            require(row and row[0], 409, "account_required")
            stored = row[0]
        # Verify outside the write lock. A concurrent reset or logout cancels deletion.
        try:
            self.hasher.verify(stored, password)
        except VerificationError:
            raise Problem(400, "wrong_password") from None
        with self.authorized(bearer) as (db, _, current, _):
            require(current == archive and db.execute(
                "DELETE FROM accounts WHERE archive=? AND password_hash=?", (archive, stored)
            ).rowcount, 409, "account_changed")
            db.execute("DELETE FROM pairings WHERE issuer IN (SELECT id FROM devices WHERE archive=?)", (archive,))
            db.execute("DELETE FROM devices WHERE archive=?", (archive,))
            db.execute("DELETE FROM receipts WHERE archive=?", (archive,))
            db.execute("DELETE FROM versions WHERE archive=?", (archive,))
            db.execute("DELETE FROM events WHERE archive=?", (archive,))
            db.execute("DELETE FROM archives WHERE id=?", (archive,))

    def join(self, code, name, *, registration=None, verified=None):
        name = device_name(name)
        key = credential(code)
        recovery = "recover-" + token()
        with self.transaction() as (db, now):
            if db.execute("DELETE FROM invites WHERE hash=? AND expires>?", (key, now)).rowcount:
                if db.execute("SELECT 1 FROM registration_policy").fetchone():
                    require(registration and verified, 400, "email_required")
                    require(db.execute("DELETE FROM mail_codes WHERE invite=? AND recipient=? AND proof=? "
                                       "AND expires>? AND attempts>0",
                                       (key, digest(verified[0]), verified[1], now)).rowcount,
                            400, "invalid_email_code")
                if self.capacity is not None:
                    require(db.execute("SELECT count(*) FROM archives").fetchone()[0] < self.capacity, 409, "archive_limit")
                archive = uid()
                db.execute("INSERT INTO archives(id,recovery) VALUES (?,?)", (archive, digest(recovery)))
                event(db, now, "create", archive)
            else:
                require(not verified, 400, "invalid_invite")
                row = db.execute("SELECT id FROM archives WHERE recovery=?", (key,)).fetchone()
                require(row, 401, "invalid_credential")
                archive = row[0]
                for old in db.execute("SELECT id FROM devices WHERE archive=? AND access IS NOT NULL",
                                      (archive,)).fetchall():
                    self._revoke(db, now, archive, old[0])
                db.execute("UPDATE archives SET recovery=? WHERE id=?", (digest(recovery), archive))
                db.execute("UPDATE accounts SET password_hash=NULL WHERE archive=?", (archive,))
                event(db, now, "recover", archive)
            if registration:
                user, encoded = registration
                try:
                    db.execute("INSERT INTO accounts VALUES(?,?,?) ON CONFLICT(archive) DO UPDATE "
                               "SET password_hash=excluded.password_hash WHERE username=excluded.username",
                               (user, archive, encoded))
                    if verified:
                        db.execute("INSERT INTO account_emails VALUES(?,?)", (verified[0], archive))
                except sqlite3.IntegrityError:
                    raise Problem(409, "registration_failed") from None
                require(db.execute("SELECT changes()").fetchone()[0], 409, "registration_failed")
                event(db, now, "register", archive)
            return dict(self._grant(db, now, archive, name), recovery=recovery)

    @staticmethod
    def authenticate(db, now, bearer):
        row = db.execute("SELECT id,archive,seen FROM devices WHERE access=? AND access_until>?",
                         (credential(bearer), now)).fetchone()
        require(row, 401, "sign_in_again")
        # Use of the new access token confirms the response reached the browser.
        db.execute("DELETE FROM browser_retries WHERE device=?", (row["id"],))
        if row["seen"] < now - 60:
            db.execute("UPDATE devices SET seen=? WHERE id=?", (now, row["id"]))
        return row

    @contextmanager
    def authorized(self, bearer):
        with self.transaction() as (db, now):
            who = self.authenticate(db, now, bearer)
            yield db, now, who["archive"], who["id"]

    def refresh(self, value, expected_device=None, browser_retry=None):
        key = credential(value)
        # A tab can lose the Set-Cookie response after the DB has already committed.
        # Only the same cookie AND outstanding browser request may retry that handoff.
        if browser_retry is not None:
            require(isinstance(browser_retry, str) and re.fullmatch("[a-f0-9]{32}", browser_retry))
            retry_hash = digest(key + ":" + browser_retry)
        with self.transaction() as (db, now):
            row = db.execute("SELECT * FROM devices WHERE refresh=? AND refresh_until>?",
                             (key, now)).fetchone()
            if row is None and browser_retry is not None:
                row = db.execute("SELECT d.*, r.expires AS original_expiry FROM browser_retries r "
                                 "JOIN devices d ON d.id=r.device WHERE r.request_hash=? AND r.expires>? "
                                 "AND d.refresh IS NOT NULL AND d.refresh_until>?", (retry_hash, now, now)).fetchone()
            require(row, 401, "sign_in_again")
            # An old tab must not rotate a cookie already replaced by a different login.
            require(expected_device is None or row["id"] == expected_device, 401, "sign_in_again")
            db.execute("DELETE FROM browser_retries WHERE device=?", (row["id"],))
            if browser_retry is not None:
                expiry = row["original_expiry"] if "original_expiry" in row.keys() else row["refresh_until"]
                db.execute("INSERT INTO browser_retries VALUES (?,?,?)", (row["id"], retry_hash, expiry))
            return self._grant(db, now, row["archive"], row["name"], row["id"])

    def revoke(self, bearer, device=None):
        with self.authorized(bearer) as (db, now, archive, caller):
            self._revoke(db, now, archive, device or caller)

    def pair(self, bearer):
        with self.authorized(bearer) as (db, now, archive, device):
            db.execute("DELETE FROM pairings WHERE expires<=? OR issuer=?", (now, device))
            code = secrets.token_hex(6).upper()
            key = uid()
            db.execute("INSERT INTO pairings(id,issuer,code,expires) VALUES (?,?,?,?)",
                       (key, device, digest(code), now + PAIR_TTL))
            event(db, now, "pair", archive, device)
            return dict(id=key, code=code, expires_in=PAIR_TTL)

    def claim(self, code, name):
        ticket = token()
        with self.transaction() as (db, now):
            row = db.execute("SELECT id FROM pairings WHERE code=? AND expires>?",
                             (credential(code), now)).fetchone()
            require(row, 401, "invalid_credential")
            db.execute("UPDATE pairings SET code=NULL,ticket=?,name=? WHERE id=?",
                       (digest(ticket), device_name(name), row["id"]))
            return dict(ticket=ticket, id=row["id"])

    def approve(self, bearer, key):
        with self.authorized(bearer) as (db, now, archive, caller):
            require(db.execute("UPDATE pairings SET approved=1 WHERE issuer=? AND id=? AND expires>? "
                               "AND ticket IS NOT NULL AND approved=0", (caller, key, now)).rowcount,
                    409, "pairing_unavailable")
            event(db, now, "approve", archive, caller)

    def complete(self, ticket):
        with self.transaction() as (db, now):
            row = db.execute("SELECT p.*, d.archive FROM pairings p JOIN devices d ON p.issuer=d.id "
                             "WHERE ticket=? AND expires>? AND d.refresh_until>? AND d.access IS NOT NULL",
                             (credential(ticket), now, now)).fetchone()
            require(row, 401, "pairing_expired")
            require(row["approved"], 409, "approval_pending")
            db.execute("DELETE FROM pairings WHERE id=?", (row["id"],))
            return self._grant(db, now, row["archive"], row["name"])

    def devices(self, bearer):
        with self.authorized(bearer) as (db, now, archive, device):
            devices = db.execute("SELECT id,name,seen FROM devices WHERE archive=? AND access IS NOT NULL "
                                 "AND refresh_until>? ORDER BY seen DESC", (archive, now))
            requests = db.execute("SELECT id,name,expires FROM pairings WHERE issuer=? AND name IS NOT NULL "
                                  "AND approved=0 AND expires>?", (device, now))
            return dict(devices=list(map(dict, devices)), pending=list(map(dict, requests)))

    def read(self, bearer, version=None, match=None):
        with self.authorized(bearer) as (db, _, archive, _):
            if version is None:
                version = db.execute("SELECT head FROM archives WHERE id=?", (archive,)).fetchone()[0]
                if not version:
                    return None
            row = db.execute("SELECT etag FROM versions WHERE archive=? AND version=?", (archive, version)).fetchone()
            require(row, 404, "version_unavailable")
            body = None if row[0] == match else db.execute(
                "SELECT body FROM versions WHERE archive=? AND version=?", (archive, version)).fetchone()[0]
            return row[0], body

    def versions(self, bearer, before, limit):
        with self.authorized(bearer) as (db, _, archive, _):
            rows = db.execute("SELECT version,ts,device,etag,length(body) AS size FROM versions "
                              "WHERE archive=? AND version<? ORDER BY version DESC LIMIT ?", (archive, before, limit))
            return dict(versions=list(map(dict, rows)))

    def write(self, bearer, body, nonce, match, create, key_id=None):
        require(isinstance(nonce, str) and re.fullmatch(r"[a-zA-Z0-9_-]{16,96}", nonce), 400, "nonce_required")
        require((match is not None) != (create is not None), 428, "condition_required")
        require(create is None or create == "*")
        checksum = digest(body)
        with self.authorized(bearer) as (db, now, archive, device):
            db.execute("DELETE FROM receipts WHERE expires<=?", (now,))
            receipt = db.execute("SELECT * FROM receipts WHERE archive=? AND device=? AND nonce=?",
                                 (archive, device, nonce)).fetchone()
            if receipt:
                require(checksum == receipt["digest"], 409, "nonce_reused")
                return receipt["etag"], receipt["version"]
            head = db.execute("SELECT head FROM archives WHERE id=?", (archive,)).fetchone()[0]
            if head:
                current = db.execute("SELECT etag FROM versions WHERE archive=? AND version=?", (archive, head)).fetchone()
                require(current and match == current[0], 412, "pull_again")
            else:
                require(create == "*", 412, "pull_again")
            # Only the first successful write can choose a mode. Old clients never
            # send a key ID and cannot overwrite an account-managed revision.
            row = self._account_sync(db, archive)
            if key_id is not None:
                require(row and (not head or row["key_id"] == key_id), 409, "sync_mode_changed")
                require(digest(self._account_key(db, archive)) == key_id, 409, "sync_key_changed")
                if not head:
                    db.execute("INSERT INTO account_sync VALUES(?,?)", (archive, key_id))
            else:
                require(not row or not row["key_id"], 409, "update_client")
            version = head + 1
            etag = '"' + uid() + '"'
            db.execute("INSERT INTO versions VALUES(?,?,?,?,?,?)", (archive, version, etag, device, now, body))
            db.execute("UPDATE archives SET head=? WHERE id=?", (version, archive))
            db.execute("INSERT INTO receipts VALUES(?,?,?,?,?,?,?)",
                       (archive, device, nonce, checksum, etag, version, now + 86400))
            db.execute("DELETE FROM versions WHERE archive=? AND version<=?", (archive, version - HISTORY))
            event(db, now, "write", archive, device)
            return etag, version

    def stats(self):
        with self.transaction(False) as (db, _):
            return {"archives": [dict(r) for r in db.execute(
                "SELECT id,head,count(version) retained,coalesce(sum(length(body)),0) bytes FROM archives "
                "LEFT JOIN versions ON id=archive GROUP BY id")],
                "counts": dict(db.execute("SELECT action,count(*) FROM events GROUP BY action"))}

    def backup(self, target):
        dest = Path(target).absolute()
        require(not os.path.lexists(dest), 409, "backup_to_new_path")
        tmp = dest.with_name(f".backup-{uid()}.sqlite")
        tmp.touch(mode=0o600, exist_ok=False)
        try:
            with closing(sqlite3.connect(tmp)) as writer:
                with self.transaction(False) as (db, _):
                    db.backup(writer)
                require(writer.execute("PRAGMA integrity_check").fetchone()[0] == "ok", 500, "integrity")
            os.link(tmp, dest)
        finally:
            tmp.unlink(missing_ok=True)

    @classmethod
    def restore(cls, source, target):
        """Restore to a new file only. Rotate every authority and ETag before serving it."""
        require(Path(source).is_file())
        target = Path(target).absolute()
        require(not os.path.lexists(target), 409, "restore_to_new_path")
        dest = target.with_name(f".restore-{uid()}.sqlite")
        dest.touch(mode=0o600, exist_ok=False)
        try:
            cls._restore_offline(source, dest, target.with_name(target.name + ".sync-key"))
            # Never expose a database with old sessions or overwrite a live target.
            os.link(dest, target)
        finally:
            dest.unlink(missing_ok=True)
        return cls(target)

    @classmethod
    def _restore_offline(cls, source, dest, key_path):
        with closing(sqlite3.connect(Path(source).absolute().as_uri() + "?mode=ro", uri=True)) as db:
            require(db.execute("PRAGMA integrity_check").fetchone()[0] == "ok", 500, "integrity")
            db.execute("SELECT id,head FROM archives").fetchall()
            require(not db.execute("PRAGMA foreign_key_check").fetchone(), 500, "foreign_keys")
            require(not db.execute("SELECT 1 FROM archives a WHERE a.head != "
                                   "coalesce((SELECT max(v.version) FROM versions v WHERE v.archive=a.id),0)").fetchone(),
                    500, "invalid_head")
            with closing(sqlite3.connect(dest)) as copy:
                db.backup(copy)
        result = cls(dest)
        with result.transaction() as (db, now):
            # Provision the separately protected key before making a restored DB live.
            for archive, key_id in db.execute("SELECT archive,key_id FROM account_sync"):
                require(digest(result._account_key(db, archive, path=key_path)) == key_id, 503, "sync_key_unavailable")
            db.execute("DELETE FROM invites")
            db.execute("DELETE FROM mail_codes")
            db.execute("DELETE FROM pairings")
            db.execute("DELETE FROM receipts")
            db.execute("DELETE FROM browser_retries")
            db.execute("UPDATE accounts SET password_hash=NULL")
            db.execute("UPDATE devices SET access=NULL,refresh=NULL")
            for (archive,) in db.execute("SELECT id FROM archives").fetchall():
                db.execute("UPDATE archives SET recovery=? WHERE id=?", (digest(token()), archive))
                for (version,) in db.execute("SELECT version FROM versions WHERE archive=?", (archive,)).fetchall():
                    db.execute("UPDATE versions SET etag=? WHERE archive=? AND version=?",
                               ('"' + uid() + '"', archive, version))
                event(db, now, "restore", archive)
