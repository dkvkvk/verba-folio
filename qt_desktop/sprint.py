"""Offline review selection and calendar projections over the shared archive."""
from collections import Counter
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
import json
import math
import time

from cloud_sync import loaded_web_records, merge_web_records, web_records_path
from runtime import exam_of, write_json


def section_name(uid):
    graduate = "kaoyan" in uid
    return {"listening": "听力", "cloze": "完形填空" if graduate else "选词填空",
            "matching": "阅读新题型" if graduate else "段落匹配",
            "reading1": "仔细阅读", "reading2": "仔细阅读", "reading": "仔细阅读"}.get(
                uid.partition(":")[2].lstrip(":").partition(":")[0], "其他客观题")


def timestamp(value):
    try:
        return datetime.fromisoformat(value).timestamp() if isinstance(value, str) else float(value or 0)
    except (ValueError, TypeError, OverflowError, OSError):
        return 0


def unpack(raw):
    try:
        data = json.loads(raw)
        return data if isinstance(data, dict) else {}
    except (TypeError, ValueError):
        return {}


def wrong_rows(native, records, sessions=()):
    errors, last = Counter(), Counter()
    rows = {row["uid"]: dict(row, wrong=True) for row in native}
    for uid, row in rows.items():
        errors[uid] = row.get("wrong_count", 1)
        last[uid] = timestamp(row.get("updated_at") or row.get("last_wrong_at"))
    for session in sessions:
        stamp = timestamp(session.get("submitted_at"))
        if stamp:
            for uid in unpack(session.get("answers_json")):
                last[uid] = max(last[uid], stamp)
    for row in records["attempts"]:
        if not row.get("chosen") and not row.get("sim_id"):
            continue
        uid = row["uid"]
        last[uid] = max(last[uid], timestamp(row.get("submitted_at")))
        if not row["is_correct"]:
            errors[uid] += 1
            if uid in rows:
                continue
            key = row.get("paper_key") or uid.partition(":")[0]
            rows[uid] = dict(row, paper_key=key, exam_type="esq" if key.startswith("custom-") else exam_of({"paper_key": key}),
                             section=uid.partition(":")[2].lstrip(":").partition(":")[0], has_answer=True,
                             wrong=True, resolved=False)
    for mark in records["mastery"]:
        uid = mark["uid"]
        if uid in rows:
            prior = timestamp(rows[uid].get("updated_at") or rows[uid].get("last_wrong_at"))
            if mark["updated_at"] > prior or (mark["updated_at"] == prior and mark["resolved"]):
                rows[uid]["resolved"] = mark["resolved"]
            last[uid] = max(last[uid], mark["updated_at"])
    causes = records.get("mistakeTags", {})
    return [dict(row, wrong_count=errors[uid], last_review=last[uid],
                 mistake_tags=causes.get(uid, {}).get("tags", [])) for uid, row in rows.items()]


def select_drill(rows, exam, types, order, count, load, cause=""):
    def rank(row):
        return (0 if order == "久未复习优先" else -row["wrong_count"], row["last_review"], row["uid"])

    selected = []
    for row in sorted(rows, key=rank):
        if (exam and exam_of(row) != exam or types and section_name(row["uid"]) not in types
                or cause and cause not in row.get("mistake_tags", ())
                or order == "仅待攻克错题" and row.get("resolved")):
            continue
        question = load(row["uid"])
        if question and question.get("answer") and question.get("choices"):
            selected.append(dict(question, resolved=row.get("resolved", False), last_review=row["last_review"]))
        if len(selected) == count:
            break
    return selected


def save_drill(window, rows, answers):
    current = loaded_web_records(window)
    prior = {row["uid"]: row["updated_at"] for row in current["mastery"]}
    attempts, mastery = [], []
    now = time.time()
    for row in rows:
        uid = row["uid"]
        if uid not in answers:
            continue
        right = answers[uid] == row["answer"]
        attempts.append(dict(uid=uid, paper_key=row["paper_key"], q_no=row["q_no"], chosen=answers[uid],
                             answer=row["answer"], is_correct=int(right), submitted_at=now, round_finished=True,
                             stem=(row.get("stem") or "")[:200]))
        mastery.append(dict(uid=uid, resolved=right, updated_at=max(now, prior.get(uid, 0) + .001, row.get("last_review", 0) + .001)))
    write_json(web_records_path(window), merge_web_records(current, {"attempts": attempts, "mastery": mastery}))


@dataclass
class ActivityDay:
    day: date
    words: int = 0
    minutes: int = 0
    answers: int = 0
    correct: int = 0
    chars: int = 0
    drafts: int = 0
    scores: list = field(default_factory=list)
    weak: Counter = field(default_factory=Counter)
    added: int = 0
    mastered: int = 0

    @property
    def level(self):
        score = self.words + self.minutes + self.answers * 2 + math.ceil(self.chars / 20)
        return sum(score >= threshold for threshold in (1, 10, 30))

    @property
    def detail(self):
        return f"{self.day} · 背词 {self.words} · 做题 {self.answers} · 写译 {self.chars} 字 · 专注 {self.minutes} 分钟"

    def answer(self, uid, right):
        self.answers += 1
        if right:
            self.correct += 1
        else:
            self.weak[section_name(uid)] += 1


def activity_days(snapshot, records, today=None):
    today = today or date.today()
    days = {}
    for offset in reversed(range(90)):
        day = today - timedelta(days=offset)
        item = days[day] = ActivityDay(day)
        for replica in snapshot.get("vocab_study", {}).get("daily_stats", {}).get(str(day), {}).values():
            item.words += replica.get("words", 0) + replica.get("reviews", 0)
            item.minutes += replica.get("focus_minutes", 0)

    def at(value):
        try:
            return days.get(datetime.fromtimestamp(timestamp(value)).date())
        except (ValueError, OverflowError, OSError):
            return None

    for row in records.get("attempts", []):
        if row.get("chosen") and (item := at(row.get("submitted_at"))):
            item.answer(row["uid"], row["is_correct"])
    for row in (snapshot.get("study") or {}).get("sessions", []):
        if not (item := at(row.get("submitted_at"))):
            continue
        result = unpack(row.get("result_json"))
        if not result.get("detail"):
            item.answers += result.get("correct", 0) + result.get("wrong", 0)
            item.correct += result.get("correct", 0)
        for uid, detail in (result.get("detail") or {}).items():
            if detail.get("verdict") in ("correct", "wrong"):
                item.answer(uid, detail["verdict"] == "correct")
    for row in records.get("compositions", []):
        text = "".join(row["draft"].split())
        if text and (item := at(row.get("updated_at"))):
            item.chars += len(text)
            item.drafts += 1
            if type(row.get("selfScore")) in (int, float):
                item.scores.append(row["selfScore"])
    for card in snapshot.get("vocabulary", []):
        if item := at(card.get("added_at")):
            item.added += 1
        if card.get("stage", 0) >= 3 and (item := at(card.get("mastered_at"))):
            item.mastered += 1
    return list(days.values())


def weekly_markdown(days, reminders=()):
    week = days[-7:]
    answers = sum(d.answers for d in week)
    correct = sum(d.correct for d in week)
    scores = [value for day in week for value in day.scores]
    errors = sum((day.weak for day in week), Counter())
    top = sorted(errors, key=lambda key: (-errors[key], key))[:3]
    rate = f"{int(100 * correct / answers + .5)}%（{correct}/{answers}）" if answers else "—"
    weak = "、".join(f"{key} {errors[key]} 题" for key in top) or "暂无"
    mean = f"{sum(scores)/len(scores):.1f}" if scores else "—"
    advice = f"优先重做{top[0]}错题，隔天再测 5 题。" if top else "每天完成词卡目标，安排一次限时小测。"
    tips = ("\n\n## 防坑重点 Top 3（当前待攻克错题）\n\n" + "\n".join("- " + tip for tip in reminders)) if reminders else ""
    return f"""# 备考周报 · {week[0].day} 至 {week[-1].day}

- 活跃 {sum(d.level > 0 for d in week)} / 7 天 · 背词 {sum(d.words for d in week)} 次 · 专注 {sum(d.minutes for d in week)} 分钟
- 客观题正确率 {rate}
- 薄弱题型 Top 3（按错题数） · {weak}
- 写译 {sum(d.drafts for d in week)} 次 · 平均自评 {mean}
- 新增词汇 {sum(d.added for d in week)} · 掌握词汇 {sum(d.mastered for d in week)}

## 下周建议

{advice}{tips}"""
