"""Strict exam timing, scorecards and offline concordance. No UI or network I/O."""
from collections import Counter
from datetime import date
from functools import lru_cache
from html import escape
import time
from uuid import uuid4

from runtime import ASSETS, exam_of, read_json
from study_tools import markdown, tsv_field

EXAMS = {"cet4": "四级", "cet6": "六级", "kaoyan": "考研"}
DIMENSIONS = ("审题切题", "结构连贯", "词汇丰富", "句式多样", "语法准确")


def stages(exam):
    if exam == "kaoyan":
        return [("整卷", 10800)]
    return [("写作", 1800), ("听力", 1500 if exam == "cet4" else 1800), ("阅读与翻译", 4200)]


def complete(exam, questions):
    counts = Counter(q["section"] for q in questions)
    return counts["writing"] and counts["translation"] and (
        counts["reading1"] > 0 if exam == "kaoyan" else
        counts["listening"] == 25 and counts["cloze"] == counts["matching"] == 10 and
        counts["reading1"] + counts["reading2"] == 10)


class ExamClock:
    """Advancing after suspension charges every missed deadline, without resetting the timer."""
    def __init__(self, exam, key, saved=None, now=None):
        self.plan = stages(exam)
        self.state = saved or dict(id=uuid4().hex, exam=exam, paper_key=key, used=[], answers={}, drafts={},
                                   played=False, since=time.time() if now is None else now)
        self.state["resumed"] = bool(saved)

    @property
    def phase(self):
        return len(self.state["used"])

    @property
    def done(self):
        return self.phase >= len(self.plan)

    def allows(self, section):
        return not self.done and (len(self.plan) == 1 or self.phase == {"writing": 0, "listening": 1}.get(section, 2))

    def remaining(self, now):
        return 0 if self.done else max(0, self.plan[self.phase][1] - max(0, now - self.state["since"]))

    def advance(self, now, early=False):
        while not self.done and (early or self.remaining(now) <= 0):
            elapsed = self.plan[self.phase][1] - self.remaining(now)
            self.state["used"].append(int(elapsed + .5))
            self.state["since"] += elapsed
            early = False

    def consume(self, now):
        if len(self.plan) == 1 or self.phase != 1 or self.state["played"] or self.remaining(now) <= 0:
            return False
        self.state["played"] = True
        return True


def objective(exam, questions, answers=None):
    score = audio = 0
    for q in questions:
        section = q["section"]
        if section in ("writing", "translation"):
            continue
        audio += section == "listening"
        if answers is not None and (not q.get("answer") or answers.get(q["uid"]) != q["answer"]):
            continue
        if exam == "kaoyan":
            score += 50 if section == "cloze" else 200
        elif section == "cloze":
            score += 355
        elif section == "matching" or (section == "listening" and audio <= 15):
            score += 710
        else:
            score += 1420
    return score / 100


def assessed(row):
    graduate = row["exam"] == "kaoyan"
    translation = (1500 if row["paper_key"].endswith("-2") else 1000) if graduate else 10650
    writing = 4000 - translation if graduate else 10650
    for field, title, cap in (("writing", "写作", writing), ("translation", "翻译", translation)):
        levels = row.get(field) or []
        valid = len(levels) == 5 and all(type(n) is int and 0 <= n <= 3 for n in levels)
        yield title, sum(levels) * cap if valid else None, cap


def total(row):
    scores = [value for _, value, _ in assessed(row)]
    if None not in scores:
        return (round(row["objective"] * 100) + (sum(scores) + 7) // 15) / 100


def breakdown(questions, row):
    exam = row["exam"]
    first, label = ("cloze", "完形") if exam == "kaoyan" else ("listening", "听力")
    result = []
    if questions is not None:
        for is_first, name in ((True, label), (False, "阅读")):
            items = [q for q in questions if (q["section"] == first) == is_first]
            result.append((name, objective(exam, items, row.get("answers", {})), objective(exam, items)))
    for name, value, cap in assessed(row):
        result.append((name, None if value is None else ((value + 7) // 15) / 100, cap / 100))
    return result


@lru_cache(maxsize=1)
def concordance():
    path = ASSETS / "exam-freq.json"
    return read_json(path if path.exists() else ASSETS.parents[1] / "web/exam-freq.json", {})


def mastered(card):
    return card.get("stage", 0) >= 3 or card.get("cleared") or card.get("mastered")


def known_words(cards, cleared=None):
    known = {c["term"].casefold() for c in cards if mastered(c)}
    known.update(k.casefold() for k, flag in (cleared or {}).items() if flag.get("value") is True)
    return known


def frequency(entries, cards, years, minimum, unknown, year=None, cleared=None):
    known = known_words(cards, cleared)
    year = year or date.today().year
    rows = []
    for item in entries:
        if unknown and item["term"] in known:
            continue
        dates = [d for d in item["years"] if not years or year - years < int(d[:4]) <= year]
        count = sum(item["years"][d] for d in dates)
        if count >= max(1, minimum):
            rows.append(dict(item, count=count, dates=dates))
    return sorted(rows, key=lambda r: (-r["count"], r["term"]))


def enhanced_tsv(cards, entries, records, extras, native_notes=()):
    index = {e["term"]: e for e in entries}
    notes = {n["uid"]: n["text"] for n in native_notes}
    notes.update({n.get("uid") or n.get("paper_key"): n["note"] for n in records.get("notes", [])})
    lines = [["Word", "Meaning", "Phonetic", "Tags", *extras]]
    for c in cards:
        e = index.get(c["term"].casefold(), {})
        source = (c.get("contexts") or [{}])[0]
        personal = (ctx.get("note") or notes.get(ctx.get("uid")) or notes.get(ctx.get("paper_key"))
                    for ctx in c.get("contexts", []))
        fields = dict(example=e.get("example") or source.get("sentence"),
                      frequency=f"考频_{e['count']}" if e else "",
                      note=c.get("note") or next(filter(None, personal), None) or notes.get(e.get("paper_key")))
        lines.append([c["term"], c.get("meaning"), c.get("usphone") or c.get("ukphone"),
                      " ".join(c.get("tags", [])), *(fields[k] for k in extras)])
    return "\n".join("\t".join(map(tsv_field, line)) for line in lines) + "\n"


def booklet(records, wrong, cards, entries, exam, days, modules, solutions, now=None, cleared=None):
    since = (now or time.time()) - days * 86400
    def recent(stamp):
        return not days or stamp >= since

    def matches(r):
        return (r.get("exam") or exam_of(r)) == exam

    groups = {}
    if "wrong" in modules:
        rows, included, shown = [], [], set()
        for q in sorted(wrong, key=lambda r: (r["paper_key"], str(r.get("q_no") or 0).zfill(5))):
            if q.get("resolved") or not matches(q) or not recent(q["last_review"]):
                continue
            included.append(q.get("uid"))
            listening = q.get("section") == "listening"
            material = q.get("context")
            key = (q["paper_key"], material)
            if material and key not in shown and (not listening or solutions):
                rows.append([q["paper_key"] + (" · 听力原文" if listening else " · 阅读材料"), material])
                shown.add(key)
            rows.append([f"{q['paper_key']} · {q['q_no']}", q.get("stem"),
                         *(f"{k}. {v}" for k, v in q["choices"]),
                         *(["答案 "+str(q.get("answer") or ""), q.get("analysis_text")] if solutions else ["我的选择 ______"])])
        groups["待攻克错题"] = rows
        if solutions:
            from reading_core import cause_stats
            tips = cause_stats(records, included)[2]
            if tips:
                groups["防坑重点 Top 3"] = [[tip] for tip in tips]
    if "highlights" in modules:
        colors = {"green": "绿", "yellow": "黄", "blue": "蓝"}
        groups["长难句与札记"] = [[colors[h["color"]]+" · "+h["paper_key"], h["text"], h["note"] if solutions else "札记 ______"]
                             for h in records["highlights"] if not h["deleted"] and matches(h) and recent(h["updated_at"])]
    if "words" in modules:
        index = {r["term"]: r for r in entries}
        known = known_words(cards, cleared)
        selected = {}
        for card in cards:
            k = card["term"].casefold()
            if k in known or not recent(max(card.get(f, 0) for f in ("updated_at", "added_at", "reviewed_at"))):
                continue
            if k in index or any(matches(row) for row in card.get("contexts", [])) or card.get("exam") == exam:
                selected[k] = card
        if not days:
            for item in [r for r in entries if r["term"] not in known][:50]:
                selected.setdefault(item["term"], item)
        rows = []
        for k, c in selected.items():
            e = index.get(k, {})
            ctx = next((r for r in c.get("contexts", []) if matches(r)), {})
            rows.append([c["term"], c.get("usphone") or c.get("ukphone") or e.get("usphone"),
                         (c.get("meaning") or e.get("meaning")) if solutions else "释义 __________",
                         e.get("example") or ctx.get("sentence"), e.get("paper_key") or ctx.get("paper_key")])
        groups["生词与高频词"] = rows
    if "writing" in modules:
        tasks = {r["uid"]: r["prompt"] for r in read_json(ASSETS / "writing-tasks.json", [])}
        rows = []
        for r in sorted(records["compositions"], key=lambda c: -c["updated_at"]):
            if not matches(r) or not recent(r["updated_at"]) or (r.get("selfScore") or 0) < 10:
                continue
            rubric = " · ".join(f"{k} {v}" for k, v in zip(DIMENSIONS, r.get("rubric", [])))
            draft = (r.get("revisions") or [{}])[-1].get("text") or r["draft"]
            rows.append([r["paper_key"], r.get("customPrompt") or tasks.get(r["uid"]) or r["uid"],
                         *([draft, rubric, r.get("reflection")] if solutions else ["重写 __________"])])
        groups["写译润色与复盘"] = rows
    return {k: v for k, v in groups.items() if v}


def format_booklet(groups, html=False):
    output = ["<h1>考前速记册</h1>" if html else "# 考前速记册"]
    for title, rows in groups.items():
        output.append(f"<h2>{escape(title)}</h2>" if html else "## " + markdown(title))
        for row in rows:
            if html:
                text = "<br>".join(escape(str(s)).replace("\n", "<br>") for s in row[1:] if s)
                tone = {"黄": "#f5e6b2", "绿": "#d9ecd8", "蓝": "#dce9f7"}.get(str(row[0])[:1])
                ink = f' style="background-color:{tone}"' if title == "长难句与札记" and tone else ""
                output.append(f"<p><b{ink}>{escape(str(row[0]))}</b><br>{text}</p>")
            else:
                output.append("  \n".join(markdown(s) for s in row if s))
    return "\n\n".join(output)
