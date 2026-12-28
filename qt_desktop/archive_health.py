"""Read-only projections of the local archive and a validated, immutable import choice."""
from dataclasses import dataclass
from datetime import datetime
import json

from cloud_sync import (apply_remote_payload, build_sync_payload, diff_sync_preview, merge_web_records,
                        normalize_web_records, read_local_backup, sync_digest)
from lan import mark_key
from sprint import timestamp, wrong_rows


LABELS = {"vocabulary": "词卡", "wrong": "错题", "mistakeTags": "错因标注", "compositions": "写译习作",
          "examSims": "全真模考", "videoLinks": "视频绑定", "highlights": "高亮摘抄"}
DETAILS = {"mastery": "掌握状态", "attempts": "作答记录", "notes": "笔记", "bookmarks": "收藏"}


def _wrong_index(native, records):
    return {row["uid"]: (row["wrong_count"], bool(row.get("resolved")), row["last_review"])
            for row in wrong_rows(native, records)}


def _marks(snapshot):
    return {mark_key(row) for row in (snapshot.get("study") or {}).get("text_marks", [])}


def _live(rows):
    return sum(not row.get("deleted") for row in rows)


def overview(payload):
    snapshot = payload["snapshot"]
    records = normalize_web_records(payload.get("web_records"))
    wrong = _wrong_index((snapshot.get("study") or {}).get("wrong_book", []), records)
    return {
        "vocabulary": len(snapshot["vocabulary"]),
        "wrong": sum(not resolved for _, resolved, _ in wrong.values()),
        "mistakeTags": _live(records.get("mistakeTags", {}).values()),
        "compositions": sum(bool(row["draft"].strip()) for row in records["compositions"]),
        "examSims": len(records["examSims"]),
        "videoLinks": _live(records["videoLinks"]),
        "highlights": _live(records["highlights"]) + len(_marks(snapshot)),
        "bytes": len(json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")),
    }


def overview_text(window):
    values = overview(build_sync_payload(window, include_manual_fixes=True))
    stamps = [entry.get("at", 0) for entry in window.prefs.get("cloud_checkpoints", {}).values()]
    last = max([window.prefs.get("last_lan_sync", 0), window.prefs.get("verba_last_sync", 0), *stamps])
    when = datetime.fromtimestamp(last).strftime("%Y-%m-%d %H:%M") if last else "暂无记录"
    metrics = [("待攻克错题" if k == "wrong" else name) + " " + str(values[k]) for k, name in LABELS.items()]
    return "　·　".join(metrics[:4]) + "\n" + "　·　".join(metrics[4:]) + (
        f"\n估算体积 {values['bytes'] / 1024:.1f} KiB　·　最近同步 {when}")


def _project_wrong(left, right):
    # SQLite unions rows by uid, retaining the larger count and newer mastery.
    native = {r["uid"]: r for r in (left.get("study") or {}).get("wrong_book", [])}
    for row in (right.get("study") or {}).get("wrong_book", []):
        uid = row["uid"]
        prior = native.get(uid)
        if prior is None:
            native[uid] = row
            continue
        def edited(item):
            return timestamp(item.get("updated_at") or item.get("last_wrong_at"))
        current = row if edited(row) > edited(prior) else prior
        native[uid] = dict(current, wrong_count=max(prior["wrong_count"], row["wrong_count"]))
    return native.values()


def import_changes(local, remote):
    changes = diff_sync_preview(local, remote)["incoming"]
    left, right = local["snapshot"], remote["snapshot"]
    before = normalize_web_records(local["web_records"])
    after = merge_web_records(before, remote["web_records"])
    prior = _wrong_index((left.get("study") or {}).get("wrong_book", []), before)
    merged = _wrong_index(_project_wrong(left, right), after)
    changes["wrong"] = dict(added=len(merged.keys() - prior.keys()),
                            updated=sum(merged[k] != prior[k] for k in merged.keys() & prior.keys()))
    for key in LABELS:
        changes.setdefault(key, dict(added=0, updated=0))
    for field, identity in (
        ("attempts", lambda r: (r["uid"], r.get("submitted_at", 0), r["chosen"])),
        ("notes", lambda r: r.get("uid") or r["paper_key"]),
        ("bookmarks", lambda r: r.get("uid") or r["paper_key"] + "::" + str(r.get("q_no", ""))),
    ):
        old = {identity(row): row for row in before[field]}
        new = {identity(row): row for row in after[field]}
        changes[field] = dict(added=len(new.keys() - old.keys()),
                              updated=sum(new[k] != old[k] for k in new.keys() & old.keys()))
    # New tombstones have no visible items. Surface any deletion of an existing item.
    for key, identity in (("videoLinks", lambda row: row["key"]), ("highlights", lambda row: (row["paper_key"], row["id"])),
                          ("mistakeTags", lambda row: row["uid"])):
        def index(group):
            rows = group.get(key, {})
            return {identity(row): row for row in (rows.values() if isinstance(rows, dict) else rows)}
        old, new = index(before), index(after)
        changes[key]["added"] = sum(not new[k].get("deleted") for k in new.keys() - old.keys())
        changes[key]["deleted"] = sum(bool(new[k].get("deleted")) and not old[k].get("deleted")
                                      for k in new.keys() & old.keys())
    changes["highlights"]["added"] += len(_marks(right) - _marks(left))
    return changes


@dataclass(frozen=True)
class ImportPreview:
    payload: dict
    digest: str
    changes: dict


def preview_import(window, path, passphrase=""):
    payload = read_local_backup(path, passphrase)
    if payload["snapshot"]["study"] and not window.api.client:
        raise ValueError("请先打开对应题库，再合并完整学习档案。")
    local = build_sync_payload(window, include_manual_fixes=True)
    return ImportPreview(payload, sync_digest(local), import_changes(local, payload))


def confirm_import(window, plan):
    if sync_digest(build_sync_payload(window, include_manual_fixes=True)) != plan.digest:
        raise ValueError("预览后本机档案已变化，请重新选择文件。")
    # Apply the exact payload already validated, even if the file on disk has changed.
    return apply_remote_payload(window, plan.payload, include_manual_fixes=True)
