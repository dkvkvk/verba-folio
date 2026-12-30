"""Local policy for registration mail. Only the sending process owns credentials."""
from dataclasses import dataclass
import json
from typing import Callable

from .store import digest, require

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


def _usage(db, now):
    # Legacy versions wrote one request per code. Keep those rows and count
    # them once, even if the earlier Mailjet branch already added provider.
    has_provider = any(c[1] == "provider" for c in db.execute("PRAGMA table_info(mail_sends)"))
    legacy = "m.provider" if has_provider else "'resend'"
    sql = f"""
        WITH attempts AS (
            SELECT ts,provider,outcome,ts>? AS today,
                   invite LIKE 'test:%' AS probe,invite LIKE 'cloudmail:%' AS relay
            FROM mail_delivery WHERE ts>?
            UNION ALL
            SELECT m.ts,{legacy},'unknown',m.ts>?,0,0 FROM mail_sends m WHERE m.ts>? AND NOT EXISTS (
                SELECT 1 FROM mail_delivery d WHERE d.ts=m.ts AND d.invite=m.invite)
        )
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
    return dict(channels=rows, revision=revision, now=now, testsPerDay=TESTS_PER_DAY)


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
