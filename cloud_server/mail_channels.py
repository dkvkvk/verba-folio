"""Local policy for registration mail. Only the sending process owns credentials."""
from dataclasses import dataclass
import json
import re
import secrets
import sqlite3
from typing import Callable

from .store import Problem, digest, require

NAMES = {"resend": "Resend", "postmark": "Postmark", "sender": "Sender",
         "mailtrap": "Mailtrap", "mailjet": "Mailjet", "elastic": "Elastic Email"}
# These names are safe to show in the admin UI. Values stay in the sending process.
CREDENTIALS = {"resend": "VERBA_RESEND_API_KEY", "sender": "VERBA_SENDER_API_KEY",
               "mailtrap": "VERBA_MAILTRAP_API_TOKEN", "postmark": "VERBA_POSTMARK_SERVER_TOKEN",
               "mailjet": "VERBA_MAILJET_API_KEY",
               "elastic": "VERBA_ELASTIC_API_KEY"}
BEARER = frozenset(("resend", "sender", "mailtrap"))
TESTS_PER_DAY = 5
DAY = 86400
MAX_LIMIT = 1_000_000
MAX_CLIENTS = 64
CLIENT_KEY_PREFIX = "vfmail_"


def default_limits(provider):
    """Conservative starting budgets, independent of the provider's actual plan."""
    if provider == "resend":
        return 90, 2700
    if provider in ("sender", "mailtrap"):
        return 20, 200
    return 5, 20


@dataclass(frozen=True)
class Source:
    sender: str
    daily: int
    monthly: int
    deliver: Callable[[str, str], None]
    probe: Callable[[str], None] | None = None
    generation: str = ""
    send_mail: Callable[..., str] | None = None


class Limited(Exception):
    """Explicit refusal before accepting a message. Never retry an ambiguous delivery."""


class Rejected(Exception):
    """Explicit non-acceptance before delivery (unapproved, auth failure or HTTP error)."""


def publish_sources(db, sources):
    """Report configuration on API startup. Admin does not need the API's environment."""
    # Do not silently activate a replacement picked up from a changed environment.
    for provider, sender in db.execute("SELECT provider,sender FROM mail_sources"):
        if provider not in sources or sources[provider].sender != sender:
            db.execute("UPDATE mail_preferences SET enabled=0,stage='unknown' WHERE provider=?", (provider,))
    db.execute("DELETE FROM mail_sources")
    db.executemany("INSERT INTO mail_sources VALUES(?,?,?,?)",
                   ((p, s.sender, s.daily, s.monthly) for p, s in sources.items()))
    # Opaque version markers are independent of the credentials, which never enter SQLite.
    db.execute("DELETE FROM mail_connections")
    db.executemany("INSERT INTO mail_connections VALUES(?,?)",
                   ((p, s.generation) for p, s in sources.items() if s.generation))


def _settings(db):
    sources = {r["provider"]: r for r in db.execute("SELECT * FROM mail_sources")}
    generations = dict(db.execute("SELECT provider,generation FROM mail_connections"))
    prefs = {r["provider"]: r for r in db.execute("SELECT * FROM mail_preferences")}
    rows = []
    for rank, (provider, name) in enumerate(NAMES.items(), 1):
        config, pref = sources.get(provider), prefs.get(provider)
        day, month = (config["daily"], config["monthly"]) if config else default_limits(provider)
        # A zero pair follows the source defaults. Explicit budgets also apply
        # when first connecting, replacing a credential or restarting the API.
        daily, monthly = (pref["daily"], pref["monthly"]) if pref and pref["daily"] else (day, month)
        # Retain the existing primary only when it was supplied by the server.
        initial = bool(config and provider == "resend" and provider not in generations)
        rows.append(dict(id=provider, name=name,
                         configured=bool(config), sender=config["sender"] if config else "",
                         position=pref["priority"] if pref else rank,
                         managed=provider in generations, generation=generations.get(provider, ""),
                         enabled=bool(config and pref["enabled"]) if pref else initial,
                         defaultDay=day, defaultMonth=month, maxDay=MAX_LIMIT, maxMonth=MAX_LIMIT,
                         daily=daily, monthly=monthly))
    return sorted(rows, key=lambda row: row["position"])


def _attempts_sql(db):
    # Legacy versions wrote one request per code. Keep those rows and count
    # them once, even if the earlier Mailjet branch already added provider.
    has_provider = any(c[1] == "provider" for c in db.execute("PRAGMA table_info(mail_sends)"))
    legacy = "m.provider" if has_provider else "'resend'"
    return f"""
        WITH attempts AS (
            SELECT ts,provider,outcome,ts>? AS today,
                   invite LIKE 'test:%' AS probe,
                   (invite LIKE 'cloudmail:%' OR invite LIKE 'app:%') AS relay,
                   CASE WHEN invite LIKE 'app:%' THEN substr(invite, 5, instr(substr(invite, 5), ':') - 1)
                        WHEN invite LIKE 'cloudmail:%' THEN 'legacy' END AS cid,
                   rowid AS seq
            FROM mail_delivery WHERE ts>?
            UNION ALL
            SELECT m.ts,{legacy},'unknown',m.ts>?,0,0,NULL,-m.rowid FROM mail_sends m WHERE m.ts>? AND NOT EXISTS (
                SELECT 1 FROM mail_delivery d WHERE d.ts=m.ts AND d.invite=m.invite)
        )
    """


def _usage(db, now):
    sql = _attempts_sql(db) + """
        SELECT provider, count(CASE WHEN today THEN 1 END) AS usedDay, count(*) AS usedMonth,
               count(CASE WHEN today AND NOT probe AND NOT relay THEN 1 END) AS codeDay,
               count(CASE WHEN NOT probe AND NOT relay THEN 1 END) AS codeMonth,
               count(CASE WHEN today AND relay THEN 1 END) AS cloudMailDay,
               count(CASE WHEN relay THEN 1 END) AS cloudMailMonth,
               count(CASE WHEN today AND NOT probe AND NOT relay AND outcome='accepted' THEN 1 END) AS codeAccepted,
               count(CASE WHEN today AND relay AND outcome='accepted' THEN 1 END) AS cloudMailAccepted,
               count(CASE WHEN today AND outcome='accepted' THEN 1 END) AS accepted,
               count(CASE WHEN today AND outcome IN ('failed','limited') THEN 1 END) AS failed,
               max(CASE WHEN outcome='accepted' THEN ts END) AS lastAccepted,
               max(CASE WHEN outcome='failed' THEN ts END) AS lastError,
               max(CASE WHEN outcome='limited' THEN ts END) AS lastLimited,
               max(CASE WHEN probe THEN ts END) AS lastTest,
               count(CASE WHEN today AND probe THEN 1 END) AS testsToday
        FROM attempts GROUP BY provider
    """
    cutoff, day_cutoff = now - 31 * DAY, now - DAY
    return {row["provider"]: dict(row) for row in db.execute(sql, (day_cutoff, cutoff, day_cutoff, cutoff))}


def _has_clients_table(db):
    return bool(db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='mail_clients'").fetchone())


def activity(db, now, filters):
    """Aggregate and page the same attempts as the quota meters, without exposing request data."""
    require(set(filters) <= {"provider", "source", "days", "outcome", "page"})
    provider, source = filters.get("provider", ""), filters.get("source", "")
    outcome, days, page = filters.get("outcome", ""), filters.get("days", 1), filters.get("page", 1)
    require(isinstance(provider, str) and (not provider or provider in NAMES)
            and isinstance(source, str) and (source in ("", "code", "test", "apps", "legacy")
                                             or re.fullmatch(r"app:[a-f0-9]{16}", source))
            and outcome in ("", "accepted", "failed", "limited", "problems", "pending", "unknown")
            and type(days) is int and days in (1, 7, 31) and type(page) is int and page >= 1)
    cutoff = now - days * DAY
    params = [now - DAY, cutoff, now - DAY, cutoff]
    terms = []
    if provider:
        terms.append("provider=?")
        params.append(provider)
    if source in ("code", "test", "apps"):
        terms.append({"code": "NOT probe AND NOT relay", "test": "probe", "apps": "relay"}[source])
    elif source:
        terms.append("cid=?")
        params.append(source.removeprefix("app:"))
    if outcome == "problems":
        terms.append("outcome IN ('failed','limited')")
    elif outcome:
        terms.append("outcome=?")
        params.append(outcome)
    where = " FROM attempts" + (" WHERE " + " AND ".join(terms) if terms else "")
    sql = _attempts_sql(db)
    total = db.execute(sql + "SELECT count(*)" + where, params).fetchone()[0]
    size = 15
    page = min(page, max(1, (total + size - 1) // size))
    clients = dict(db.execute("SELECT id,name FROM mail_clients")) if _has_clients_table(db) else {}
    rows = db.execute(sql + "SELECT ts,provider,outcome,probe,cid" + where
                      + " ORDER BY ts DESC,seq DESC LIMIT ? OFFSET ?", [*params, size, (page - 1) * size])
    items = []
    for ts, channel, result, probe, cid in rows:
        kind = "test" if probe else "code" if cid is None else "legacy" if cid == "legacy" else "app"
        items.append(dict(ts=ts, provider=channel if channel in NAMES else "unknown", source=kind,
                          application=clients.get(cid, ""),
                          outcome=result if result in ("accepted", "limited", "failed", "pending") else "unknown"))
    return dict(items=items, total=total, page=page, pageSize=size, now=now)


def _client_usage(db, now):
    cutoff, day_cutoff = now - 31 * DAY, now - DAY
    rows = db.execute("""
        SELECT CASE
                 WHEN invite LIKE 'app:%' THEN substr(invite, 5, instr(substr(invite, 5), ':') - 1)
                 ELSE 'legacy'
               END AS cid,
               count(CASE WHEN ts>? THEN 1 END) AS usedDay,
               count(*) AS usedMonth,
               count(CASE WHEN ts>? AND outcome='accepted' THEN 1 END) AS accepted,
               count(CASE WHEN ts>? AND outcome IN ('failed','limited') THEN 1 END) AS failed,
               max(CASE WHEN outcome='accepted' THEN ts END) AS lastAccepted
        FROM mail_delivery
        WHERE ts>? AND (invite LIKE 'app:%' OR invite LIKE 'cloudmail:%')
        GROUP BY cid
    """, (day_cutoff, day_cutoff, day_cutoff, cutoff)).fetchall()
    stats = {row["cid"]: dict(row) for row in rows}
    last_providers = {}
    for cid in stats:
        prefix = "cloudmail:%" if cid == "legacy" else f"app:{cid}:%"
        last = db.execute(
            "SELECT provider FROM mail_delivery WHERE invite LIKE ? AND outcome='accepted' ORDER BY ts DESC LIMIT 1",
            (prefix,)
        ).fetchone()
        if last:
            last_providers[cid] = last["provider"]
    return stats, last_providers


def list_clients(db, now):
    stats, last_providers = _client_usage(db, now)
    legacy_row = stats.get("legacy", {})
    legacy = dict(
        usedDay=legacy_row.get("usedDay") or 0,
        usedMonth=legacy_row.get("usedMonth") or 0,
        accepted=legacy_row.get("accepted") or 0,
        failed=legacy_row.get("failed") or 0,
        lastProvider=last_providers.get("legacy", ""),
    )
    if not _has_clients_table(db):
        return [], legacy
    items = []
    for row in db.execute("SELECT id,name,key_prefix,enabled,daily,monthly,created,rotated,last_used "
                          "FROM mail_clients ORDER BY created DESC, id DESC").fetchall():
        st = stats.get(row["id"], {})
        provider_id = last_providers.get(row["id"], "")
        items.append(dict(
            id=row["id"],
            name=row["name"],
            keyPrefix=row["key_prefix"],
            enabled=bool(row["enabled"]),
            daily=row["daily"],
            monthly=row["monthly"],
            created=row["created"],
            rotated=row["rotated"],
            lastUsed=max(row["last_used"] or 0, st.get("lastAccepted") or 0),
            lastProvider=NAMES.get(provider_id, ""),
            usedDay=st.get("usedDay") or 0,
            usedMonth=st.get("usedMonth") or 0,
            accepted=st.get("accepted") or 0,
            failed=st.get("failed") or 0,
        ))
    return items, legacy


def _client_name(value):
    require(isinstance(value, str), 400, "mail_client_name")
    cleaned = value.strip()
    require(1 <= len(cleaned) <= 40 and cleaned.isprintable() and not any(c in cleaned for c in "\r\n\t"),
            400, "mail_client_name")
    return cleaned


def _client_limits(daily, monthly):
    require(type(daily) is int and type(monthly) is int, 400, "mail_limits")
    if daily == 0 and monthly == 0:
        return 0, 0
    if daily > 0 and monthly == 0:
        require(1 <= daily <= MAX_LIMIT, 400, "mail_limits")
        return daily, 0
    if daily == 0 and monthly > 0:
        require(1 <= monthly <= MAX_LIMIT, 400, "mail_limits")
        return 0, monthly
    require(1 <= daily <= monthly <= MAX_LIMIT, 400, "mail_limits")
    return daily, monthly


def _new_client_key():
    secret = CLIENT_KEY_PREFIX + secrets.token_urlsafe(32)
    return secret, digest(secret), secret[:len(CLIENT_KEY_PREFIX) + 6]


def create_client(db, now, data):
    require(isinstance(data, dict) and set(data) <= {"name", "daily", "monthly"} and "name" in data)
    require(_has_clients_table(db), 503, "storage_unavailable")
    require(db.execute("SELECT count(*) FROM mail_clients").fetchone()[0] < MAX_CLIENTS, 409, "mail_client_limit_count")
    name = _client_name(data["name"])
    daily, monthly = _client_limits(data.get("daily", 0), data.get("monthly", 0))
    cid = secrets.token_hex(8)
    secret, key_hash, key_prefix = _new_client_key()
    try:
        db.execute(
            "INSERT INTO mail_clients(id,name,key_hash,key_prefix,enabled,daily,monthly,created,rotated,last_used) "
            "VALUES (?,?,?,?,1,?,?,?,?,0)",
            (cid, name, key_hash, key_prefix, daily, monthly, now, now)
        )
    except sqlite3.IntegrityError:
        raise Problem(409, "mail_client_exists") from None
    state = overview(db, now)
    client = next(c for c in state["clients"] if c["id"] == cid)
    return dict(client=client, secret=secret, header="X-Verba-Mail-Key", mail=state)


def update_client(db, now, data):
    require(isinstance(data, dict) and set(data) <= {"id", "name", "enabled", "daily", "monthly"} and "id" in data)
    require(_has_clients_table(db), 503, "storage_unavailable")
    cid = data["id"]
    require(isinstance(cid, str) and re.fullmatch("[0-9a-f]{16}", cid))
    row = db.execute("SELECT * FROM mail_clients WHERE id=?", (cid,)).fetchone()
    require(row is not None, 404, "mail_client_missing")
    name = _client_name(data["name"]) if "name" in data else row["name"]
    enabled = row["enabled"]
    if "enabled" in data:
        require(type(data["enabled"]) is bool)
        enabled = int(data["enabled"])
    daily = data["daily"] if "daily" in data else row["daily"]
    monthly = data["monthly"] if "monthly" in data else row["monthly"]
    daily, monthly = _client_limits(daily, monthly)
    try:
        db.execute("UPDATE mail_clients SET name=?,enabled=?,daily=?,monthly=? WHERE id=?",
                   (name, enabled, daily, monthly, cid))
    except sqlite3.IntegrityError:
        raise Problem(409, "mail_client_exists") from None
    return overview(db, now)


def rotate_client(db, now, data):
    require(isinstance(data, dict) and set(data) == {"id"})
    require(_has_clients_table(db), 503, "storage_unavailable")
    cid = data["id"]
    require(isinstance(cid, str) and re.fullmatch("[0-9a-f]{16}", cid))
    row = db.execute("SELECT id FROM mail_clients WHERE id=?", (cid,)).fetchone()
    require(row is not None, 404, "mail_client_missing")
    secret, key_hash, key_prefix = _new_client_key()
    db.execute("UPDATE mail_clients SET key_hash=?,key_prefix=?,rotated=? WHERE id=?",
               (key_hash, key_prefix, now, cid))
    state = overview(db, now)
    client = next(c for c in state["clients"] if c["id"] == cid)
    return dict(client=client, secret=secret, header="X-Verba-Mail-Key", mail=state)


def delete_client(db, now, data):
    require(isinstance(data, dict) and set(data) == {"id"})
    require(_has_clients_table(db), 503, "storage_unavailable")
    cid = data["id"]
    require(isinstance(cid, str) and re.fullmatch("[0-9a-f]{16}", cid))
    removed = db.execute("DELETE FROM mail_clients WHERE id=?", (cid,))
    require(removed.rowcount == 1, 404, "mail_client_missing")
    return overview(db, now)


def lookup_client(db, now, key_hash):
    if not _has_clients_table(db):
        return None, False
    has_any = bool(db.execute("SELECT 1 FROM mail_clients LIMIT 1").fetchone())
    row = db.execute("SELECT id,name,enabled,daily,monthly FROM mail_clients WHERE key_hash=?", (key_hash,)).fetchone()
    if row is None:
        return None, has_any
    require(bool(row["enabled"]), 403, "mail_client_disabled")
    stats, _ = _client_usage(db, now)
    st = stats.get(row["id"], {})
    return dict(
        id=row["id"],
        name=row["name"],
        daily=row["daily"],
        monthly=row["monthly"],
        usedDay=st.get("usedDay") or 0,
        usedMonth=st.get("usedMonth") or 0,
    ), has_any


def overview(db, now):
    rows = _settings(db)
    revision = digest(json.dumps(rows, sort_keys=True))
    usage = _usage(db, now)
    for row in rows:
        row.pop("generation")
        stats = usage.get(row["id"], {})
        for key in ("usedDay", "usedMonth", "codeDay", "codeMonth", "cloudMailDay", "cloudMailMonth",
                    "codeAccepted", "cloudMailAccepted", "accepted", "failed", "lastAccepted", "lastError",
                    "lastLimited", "lastTest", "testsToday"):
            row[key] = stats.get(key) or 0
        row["active"] = row["enabled"] and row["configured"]
        row["available"] = (row["active"] and row["usedDay"] < row["daily"] and row["usedMonth"] < row["monthly"]
                            and (not row["lastLimited"] or row["lastLimited"] + 60 <= now))
    clients, legacy = list_clients(db, now)
    return dict(channels=rows, clients=clients, legacyRelay=legacy,
                revision=revision, now=now, testsPerDay=TESTS_PER_DAY)


def reserve_test(db, now, provider, revision, key):
    """Charge one named provider, even before it participates in registration."""
    state = overview(db, now)
    require(revision == state["revision"], 409, "mail_changed")
    row = next((r for r in state["channels"] if r["id"] == provider), None)
    require(row and row["configured"], 409, "mail_test_config")
    require(row["testsToday"] < TESTS_PER_DAY, 429, "mail_test_limit")
    require(now - max(row["lastTest"], row["lastLimited"]) >= 60, 429, "slow_down")
    require(row["usedDay"] < row["daily"] and row["usedMonth"] < row["monthly"], 429, "mail_limits_used")
    # Leave the final registration slot available to learners.
    require(not row["active"] or (row["usedDay"] + 1 < row["daily"] and row["usedMonth"] + 1 < row["monthly"]),
            429, "mail_test_reserved")
    db.execute("DELETE FROM mail_delivery WHERE ts<=?", (now - 31 * DAY,))
    db.execute("INSERT INTO mail_delivery VALUES (?,?,?,'pending')", (now, key, provider))


def update(db, now, data):
    rows = _settings(db)
    require(data.get("revision") == digest(json.dumps(rows, sort_keys=True)), 409, "mail_changed")
    src = data.get("id")
    require(isinstance(src, str) and src in NAMES)
    item = next(row for row in rows if row["id"] == src)
    if set(data) == {"id", "daily", "monthly", "revision"}:
        data = dict(data, enabled=item["enabled"], position=item["position"])
    require(set(data) == {"id", "position", "enabled", "daily", "monthly", "revision"})
    require(type(data["enabled"]) is bool)
    require(type(data["position"]) is int and 1 <= data["position"] <= len(rows))
    daily, monthly = data["daily"], data["monthly"]
    require(type(daily) is int and type(monthly) is int and 1 <= daily <= monthly <= MAX_LIMIT,
            400, "mail_limits")
    require(not data["enabled"] or item["configured"], 409, "mail_not_ready")
    before = overview(db, now)
    if data["position"] != item["position"]:
        rows.remove(item)
        rows.insert(data["position"] - 1, item)
        # Moving one channel must not pin other channels to today's defaults.
        db.executemany("INSERT INTO mail_preferences VALUES (?,?,?,?,0,0) "
                       "ON CONFLICT(provider) DO UPDATE SET priority=excluded.priority",
                       ((r["id"], n, "ready" if r["enabled"] else "unknown", r["enabled"])
                        for n, r in enumerate(rows, 1) if r["id"] != src and n != r["position"]))
    if (daily, monthly) == (item["defaultDay"], item["defaultMonth"]):
        daily = monthly = 0
    db.execute("INSERT OR REPLACE INTO mail_preferences VALUES (?,?,?,?,?,?)",
               (src, data["position"], "ready" if data["enabled"] else "unknown", data["enabled"], daily, monthly))
    after = overview(db, now)
    for key in ("active", "available"):
        require(not any(r[key] for r in before["channels"]) or any(r[key] for r in after["channels"]), 409, "mail_last")
    return after


def reserve(db, now, key, sources, sent_at, excluded=()):
    """The caller holds BEGIN IMMEDIATE until the quota reservation commits."""
    candidates = [r for r in overview(db, now)["channels"]
                  if r["id"] in sources and r["id"] not in excluded and r["active"]]
    require(candidates or excluded, 503, "mail_unavailable")
    provider = next((r["id"] for r in candidates if r["available"]), None)
    require(provider, 429, "mail_limit")
    db.execute("INSERT INTO mail_delivery VALUES (?,?,?,'pending')", (sent_at, key, provider))
    return provider
