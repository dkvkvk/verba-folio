"""In-memory preview and selective recovery. No network, disk or live window access."""
import hashlib
import json
import re
import time
from datetime import datetime

from cloud_sync import (LAN_FORMAT, MAX_CLOUD_BYTES, NATIVE_TABLES, SYNC_FORMAT, VERSION,
                        merge_web_records, normalize_web_records, validate_native_archive)
from lan import mark_key, unpack
from vocab_study import merge_study, project_word

LABELS = {"vocabulary": "词卡", "compositions": "写译", "highlights": "高亮", "notes": "笔记",
          "videoLinks": "视频", "mastery": "掌握状态", "examSims": "模考", "mistakeTags": "错因",
          "bookmarks": "收藏", "attempts": "作答"}
DEFAULTS = {"vocabulary": dict(stage=0, due=0, reviewed_at=0, wrong_count=0, updated_at=0, meaning="",
                               contexts=[], letter_mistakes={}, tags=[]),
            "mistakeTags": dict(deleted=False, note="")}


def validate(doc):
    def fields(value, names):
        if not isinstance(value, dict) or value.keys() - set(names):
            raise ValueError("档案含未知字段，请先升级后再同步。")
    fields(doc, ("format", "lan_format", "snapshot", "web_records", "client", "user", "updated_at", "version", "vocab_study"))
    if doc.get("format") != SYNC_FORMAT or "snapshot" not in doc:
        raise ValueError("云端学习档案格式无效。")
    version = str(doc.get("version", VERSION))
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version) or tuple(map(int, version.split("."))) > tuple(map(int, VERSION.split("."))):
        raise ValueError("请先升级后再同步此档案。")
    snap = doc["snapshot"]
    fields(snap, ("format", "study", "vocabulary", "vocab_study"))
    if "vocab_study" in doc and "vocab_study" not in snap:
        snap = {**snap, "vocab_study": doc["vocab_study"]}
    fields(snap.get("vocab_study", {}), ("settings", "book_progress", "daily_stats", "cleared"))
    fields(doc.get("web_records", {}), LABELS.keys() - {"vocabulary"})
    snap = unpack(json.dumps(snap, ensure_ascii=False, allow_nan=False).encode(), max_bytes=MAX_CLOUD_BYTES)
    if any(not row["term"].strip() for row in snap["vocabulary"]):
        raise ValueError("档案含空词条。")
    if snap["study"] is not None:
        validate_native_archive(snap["study"])
    return {**doc, "snapshot": snap, "web_records": normalize_web_records(doc.get("web_records", {}), strict=True)}


def rows(doc, field):
    if not doc:
        return []
    if field == "vocabulary":
        return doc["snapshot"]["vocabulary"]
    items = doc["web_records"].get(field, [])
    return items.values() if isinstance(items, dict) else items


def comparable(field, row):
    return {**DEFAULTS.get(field, {}), **row}


def stable(value):
    # Match JS equality for 0 and 0.0. This digest is only used on this device.
    def numbers(obj):
        if isinstance(obj, float) and obj.is_integer():
            return int(obj)
        if isinstance(obj, dict):
            return {k: numbers(v) for k, v in obj.items()}
        if isinstance(obj, list):
            return [numbers(v) for v in obj]
        return obj
    return json.dumps(numbers(value), ensure_ascii=False, allow_nan=False, sort_keys=True, separators=(",", ":"))


def business(doc):
    if not doc:
        return ""
    groups = {field: sorted(stable(comparable(field, r)) for r in rows(doc, field)) for field in LABELS}
    snap = doc["snapshot"]
    for field in NATIVE_TABLES:
        skip = ("id", "paper_id") if field == "sessions" else ("session_id",) if field == "wrong_book" else ()
        groups["study." + field] = sorted(stable({k: v for k, v in r.items() if k not in skip})
                                          for r in (snap.get("study") or {}).get(field, []))
    groups["progress"] = {k: v for k, v in snap.get("vocab_study", {}).items() if v}
    return hashlib.sha256(stable(groups).encode()).hexdigest()


def index(doc, field):
    def key(row):
        if field == "vocabulary":
            return row["term"].casefold()
        if field == "highlights":
            return row["paper_key"], row["id"]
        if field == "compositions":
            return row["paper_key"], row["uid"]
        if field == "attempts":
            return row["uid"], row.get("submitted_at", 0), row["chosen"]
        if field == "bookmarks" and not row.get("uid"):
            return row["paper_key"] + "::" + str(row.get("q_no", ""))
        return row.get({"videoLinks": "key", "examSims": "id"}.get(field, "uid")) or row.get("paper_key")
    return {key(r): r for r in rows(doc, field)}


def changes(local, remote, result):
    counts = dict(local=0, remote=0, result=0, added=0, updated=0, deleted=0, remote_deleted=0, conflicts=0)
    for field in LABELS:
        a, b, m = (index(d, field) for d in (local, remote, result))
        for name, group in (("local", a), ("remote", b), ("result", m)):
            counts[name] += sum(not r.get("deleted") for r in group.values())
        for key, row in m.items():
            previous = a.get(key)
            live = previous and not previous.get("deleted")
            if key in b and not b[key].get("deleted") and row.get("deleted"):
                counts["remote_deleted"] += 1
            if live and row.get("deleted"):
                counts["deleted"] += 1
            elif not row.get("deleted"):
                if not live:
                    counts["added"] += 1
                elif comparable(field, previous) != comparable(field, row):
                    counts["updated"] += 1
            if previous and key in b and comparable(field, previous) != comparable(field, b[key]):
                counts["conflicts"] += 1
    return counts


def recoverable(past, current):
    result = []
    for field in LABELS.keys() - {"attempts"}:
        existing = index(current, field)
        for key, row in index(past, field).items():
            prev = existing.get(key)
            if not row.get("deleted") and (not prev or
                    comparable(field, dict(prev, updated_at=0)) != comparable(field, dict(row, updated_at=0))):
                result.append((field, key, row))
    return sorted(result, key=lambda item: (item[0], str(item[1])))


def recover(current, choice):
    field, key, row = choice
    previous = index(current, field).get(key, {})
    ms = field == "mistakeTags"
    stamp = max(int(time.time() * (1000 if ms else 1)), previous.get("updated_at", 0) + 1, row.get("updated_at", 0) + 1)
    if stamp > (2**53 - 1 if ms else 4102444800):
        raise ValueError("记录时间异常，无法安全恢复。")
    row = {**row, "updated_at": stamp}
    # Legacy live records can omit the flag. A field-wise merge would retain the tombstone.
    if previous.get("deleted"):
        row["deleted"] = False
    records = {} if field == "vocabulary" else {field: {key: row} if ms else [row]}
    patch = dict(format=SYNC_FORMAT, web_records=records,
                 snapshot=dict(format=LAN_FORMAT, study=None, vocabulary=[row] if field == "vocabulary" else []))
    return merge(current, validate(patch))


def merge_native(left, right):
    """Mirror sync-merge.js for previews, including remapping of device-local session ids."""
    if not left or not right:
        return right or left
    def stamp(value):
        return datetime.fromisoformat(value).timestamp() if value else 0
    def rank(row):
        return bool(row.get("submitted_at")), stamp(row.get("submitted_at") or row.get("updated_at")), row.get("state_revision", 0)
    sessions, refs = {}, []
    for source in (left, right):
        ref = {}
        for r in source["sessions"]:
            key = r.get("session_key") or stable([r.get(k) for k in ("paper_key", "started_at", "mode", "scope_json", "answers_json")])
            if key not in sessions or rank(r) > rank(sessions[key]):
                sessions[key] = r
            ref[r["id"]] = key
        refs.append(ref)
    ids = {key: i for i, key in enumerate(sessions, 1)}
    result = {**left, **right, "sessions": [dict(v, id=ids[k]) for k, v in sessions.items()]}
    for field in NATIVE_TABLES[1:]:
        records = {}
        for source, ref in zip((left, right), refs):
            for original in source.get(field, []):
                r = original.copy()
                if field == "text_marks":
                    key = mark_key(r)
                    def mark(row):
                        return isinstance(row.get("id"), str), str(row.get("id"))
                    if key not in records or mark(r) > mark(records[key]):
                        records[key] = r
                    continue
                key = (r["uid"], r.get("field")) if field == "manual_fixes" else r["uid"]
                prev = records.get(key)
                if field == "wrong_book":
                    r["session_id"] = ids.get(ref.get(r.get("session_id")))
                    r.setdefault("first_wrong_at", None)
                    r.setdefault("last_wrong_at", None)
                    if prev:
                        latest = max((prev, r), key=lambda v: stamp(v.get("updated_at") or v["last_wrong_at"]))
                        last = max((prev, r), key=lambda v: stamp(v["last_wrong_at"]))
                        first = min(filter(None, (r["first_wrong_at"], prev["first_wrong_at"])), default=None)
                        records[key] = dict(latest, session_id=last["session_id"], last_wrong_at=last["last_wrong_at"],
                                            first_wrong_at=first, wrong_count=max(r["wrong_count"], prev["wrong_count"]))
                        continue
                if not prev or stamp(r.get("updated_at") or r.get("created_at")) > stamp(prev.get("updated_at") or prev.get("created_at")):
                    records[key] = r
        result[field] = list(records.values())
    return result


def merge(local, remote):
    from vocabulary import WordBook
    if not remote:
        return local
    left, right = local["snapshot"], remote["snapshot"]
    book = WordBook.__new__(WordBook)
    book.items = {}
    for snap in (left, right):
        book.merge(snap["vocabulary"], save=False, synchronize=True)
    study = merge_study(left.get("vocab_study", {}), right.get("vocab_study", {}))
    snapshot = dict(format=LAN_FORMAT, vocabulary=[project_word(study, r) for r in book.items.values()],
                    study=merge_native(left["study"], right["study"]))
    if any(study.values()):
        snapshot["vocab_study"] = study
    return validate(dict(format=SYNC_FORMAT, version=VERSION, client="desktop", snapshot=snapshot,
                         updated_at=int(time.time()), lan_format=LAN_FORMAT,
                         web_records=merge_web_records(local["web_records"], remote["web_records"])))
