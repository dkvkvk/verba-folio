"""Plan a short offline session using the normal word book, wrong book and passage sessions."""
from collections import Counter
from dataclasses import dataclass
import random
import time

from cloud_sync import loaded_web_records, merge_web_records, web_records_path
from lan import current_snapshot
from reading_core import blocks, CAUSES
from runtime import ASSETS, read_json, write_json
from sprint import timestamp, wrong_rows
from vocab_study import PERSONAL_BOOK


@dataclass
class RoundPlan:
    minutes: int
    cards: list
    retries: list
    cause: str
    draft: dict | None


def choose_cards(items, exam, minutes, *, now=None, rng=random):
    if minutes not in (10, 15, 20):
        raise ValueError("请选择 10、15 或 20 分钟。")
    now = time.time() if now is None else now
    limit = minutes - 5
    due = sorted((row for row in items.values() if row["due"] <= now), key=lambda r: r["due"])
    if due:
        return due[:limit]
    pool = {}
    for entry in blocks():
        key = entry["expr"].casefold()
        if entry["kind"] != "polysemy" or exam not in entry["exams"] or key in items:
            continue
        pool[key] = dict(term=entry["expr"], meaning=f"考场义：{entry['examMeaning']}　常见义：{entry['common']}",
                         example=entry["example"], tags=["熟词僻义"])
    return rng.sample(list(pool.values()), min(limit, len(pool)))


def select_retries(rows, count, load):
    pending = [row for row in rows if not row.get("resolved")]
    tally = Counter(tag for row in pending for tag in row["mistake_tags"] if tag in CAUSES)
    top = max(CAUSES, key=lambda tag: tally[tag]) if tally else None
    priority = sorted(pending, key=lambda row: (top not in row["mistake_tags"], row["last_review"], row["uid"]))
    selected, cause = [], ""
    for row in priority:
        question = load(row["uid"])
        if not question or not question.get("choices") or not question.get("answer"):
            continue
        if top in row["mistake_tags"]:
            cause = CAUSES[top][0]
        selected.append(dict(question, last_review=row["last_review"]))
        if len(selected) == count:
            break
    return selected, cause


def latest_draft(records):
    drafts = [row for row in records["compositions"] if row["draft"].strip()
              and not row.get("completed_at") and "selfScore" not in row]
    if not drafts:
        return None
    draft = max(drafts, key=lambda row: row.get("updated_at", 0))
    prompt = draft.get("customPrompt")
    if not prompt:
        tasks = read_json(ASSETS / "writing-tasks.json", [])
        prompt = next((t["prompt"] for t in tasks if t["uid"] == draft["uid"]), "")
    return {"record": dict(draft), "prompt": prompt}


def plan_round(window, minutes):
    from sprint_widgets import load_question
    cards = choose_cards(window.book.items, window.exam, minutes)
    records = loaded_web_records(window)
    study = current_snapshot(window).get("study") or {}
    rows = wrong_rows(study.get("wrong_book", []), records, study.get("sessions", []))
    retries, cause = select_retries(rows, minutes // 5, lambda uid: load_question(window, uid) if window.api.client else None)
    return RoundPlan(minutes, cards, retries, cause, latest_draft(records))


def rate_word(book, card, known):
    key = card["term"].casefold()
    if key not in book.items:
        book.merge([card])
    book.rate(key, known)
    book.study.record(PERSONAL_BOOK, delta={"words" if "example" in card else "reviews": 1})


def save_draft(window, draft, text, completed=False):
    record = draft["record"]
    if record["draft"] == text and not completed:
        return
    records = loaded_web_records(window)
    key = (record["paper_key"], record["uid"])
    current = next((r for r in records["compositions"] if (r["paper_key"], r["uid"]) == key), None)
    if current != record:
        raise ValueError("草稿已在其他位置更新。请先复制当前文字，再重新打开习作。")
    now = max(time.time(), record["updated_at"] + .001)
    updated = dict(record, draft=text, updated_at=now)
    if text != record["draft"]:
        updated["ai_feedback"] = ""
    if completed:
        updated["completed_at"] = now
    write_json(web_records_path(window), merge_web_records(records, {"compositions": [updated]}))
    draft["record"] = updated


def open_passage(window):
    """Delay drawing a paper until step three. Leaving earlier creates no empty session."""
    api = window.api
    if not api.client:
        return None
    keys = [row["paper_key"] for row in api.request("papers", params={"exam": window.exam})["papers"]]
    if not keys:
        return None
    sessions = current_snapshot(window)["study"]["sessions"]
    unfinished = [s for s in sessions if s["mode"] == "passage" and not s.get("submitted_at") and s["paper_key"] in keys]
    for row in sorted(unfinished, key=lambda s: (timestamp(s.get("updated_at") or s.get("started_at")), s["id"]), reverse=True):
        data = api.request(f"sessions/{row['id']}")
        if data["questions"]:
            return data, True
    try:
        result = api.request("sessions/passage", "POST", data={"paper_keys": keys[:250], "kind": "reading"})
    except RuntimeError as exc:
        if "没有包含完整材料" in str(exc):
            return None
        raise
    return api.request(f"sessions/{result['session_id']}"), result["resumed"]


SAMPLES = (
    ("The quiet hour", "A library tested a quiet hour at noon. Instead of closing the doors, staff asked visitors "
     "to move conversations to the garden. They expected students to welcome the change. In fact, the first group "
     "to ask for a longer quiet period was a group of night workers who came in to read before going home. "
     "The librarians began asking regular visitors when they used the building and why. Their answers changed "
     "the opening hours of two more branches.\n\nWho benefited most unexpectedly, and how did the library respond?"),
    ("A different measure", "A community garden used to measure its success by the weight of vegetables it produced. "
     "One summer, a long dry spell cut the harvest in half. Yet volunteers taught sixty families how to save seeds "
     "and collect rainwater. The following spring, small gardens appeared on balconies throughout the neighbourhood. "
     "The organisers now count the people who start gardens of their own, alongside the kilos of vegetables they grow."
     "\n\nWhy did the organisers add a second measure of success?"),
)
