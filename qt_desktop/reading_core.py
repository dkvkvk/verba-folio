"""Shared local reading and mistake-tag rules. No Qt, I/O only on deck request."""
from collections import Counter
from functools import lru_cache
import json
import re
import time
from uuid import uuid4


CAUSES = {
    "location": ("定位偏差", "先圈题干关键词，再回原文核对同义改写。"),
    "syntax": ("长难句误解", "先找主干，再核对从句修饰对象和转折。"),
    "polysemy": ("熟词僻义", "用上下文检验熟词义，连同搭配一起记。"),
    "distractor": ("干扰项/偷换概念", "逐一核对主体、范围、程度和因果方向。"),
    "careless": ("审题粗心", "标出否定词和限定条件，提交前再看一遍题干。"),
    "listening": ("听力连读/走神", "重听错句，标记连读与重音，再脱稿跟读。"),
}
KIND_LABEL = {"polysemy": "熟词僻义", "collocation": "固定搭配"}


def _wire(text):
    return text.encode("utf-16-be")


def merge_causes(*groups, strict=False):
    """LWW per uid, deletion then normalized UTF-16 text break ties."""
    def invalid():
        if strict:
            raise ValueError("web_records.mistakeTags 含无效错因。")

    def rank(record):
        return (record["updated_at"], record["deleted"], _wire(",".join(record["tags"]) + "\n" + record["note"]))

    rows = {}
    for group in groups:
        if not isinstance(group, dict):
            invalid()
            continue
        for uid, row in group.items():
            if (not isinstance(uid, str) or not uid.strip() or len(uid.encode("utf-16-be", "surrogatepass")) > 600
                    or not isinstance(row, dict)
                    or uid != row.get("uid") or not isinstance(row.get("tags", []), list)
                    or not isinstance(row.get("note", ""), str) or not isinstance(row.get("deleted", False), bool)
                    or re.search(r"[\x00\ud800-\udfff]", uid + row.get("note", ""))
                    or type(row.get("updated_at")) not in (int, float) or not 0 <= row["updated_at"] <= 9007199254740991
                    or int(row["updated_at"]) != row["updated_at"]):
                invalid()
                continue
            deleted = row.get("deleted", False)
            tags = [] if deleted else [key for key in CAUSES if key in row.get("tags", [])][:3]
            note = "" if deleted else row.get("note", "").strip()[:120]
            if not tags and not deleted:
                invalid()
                continue
            item = dict(uid=uid, tags=tags, note=note, updated_at=int(row["updated_at"]), deleted=deleted)
            if uid not in rows or rank(item) > rank(rows[uid]):
                rows[uid] = item
    return {uid: rows[uid] for uid in sorted(rows, key=_wire)}


def new_cause(uid, tags, note, prior):
    stamp = max(int(time.time() * 1000), prior.get("updated_at", 0) + 1)
    return merge_causes({uid: dict(uid=uid, tags=tags, note=note, updated_at=stamp, deleted=not tags)}, strict=True)


def cause_stats(records, uids):
    eligible = set(uids)
    counts = Counter()
    total = 0
    for uid, row in records.get("mistakeTags", {}).items():
        if uid in eligible and not row.get("deleted") and row.get("tags"):
            counts.update(row["tags"])
            total += 1
    ordered = sorted(CAUSES, key=lambda key: -counts[key])
    distribution = [f"{CAUSES[key][0]}  {counts[key]} 题 · {int(counts[key] * 100 / total + .5)}%"
                    for key in ordered if counts[key]]
    reminders = [f"{CAUSES[key][0]}：{CAUSES[key][1]}" for key in ordered[:3] if counts[key]]
    return total, distribution, reminders


def paragraphs(text):
    return "\n\n".join(line.strip() for line in text.splitlines() if line.strip())


def article(title, body, translation="", category="", level="cet4"):
    from study_tools import normalize_paper
    return normalize_paper(dict(id="reader-" + uuid4().hex, title=title, level=level,
                                passages=[dict(title="", text=paragraphs(body))], questions=[],
                                reading_only=True, translation=paragraphs(translation), category=category.strip()))


def reading_time(text):
    words = len(re.findall(r"[A-Za-z]+(?:['’-][A-Za-z]+)*", text))
    return f"{words} 词 · 约 {(words + 179) // 180} 分钟"


def article_export(data):
    return {key: data[key] for key in ("id", "title", "level", "passages", "questions",
                                       "reading_only", "translation", "category")}


@lru_cache(maxsize=1)
def blocks():
    from runtime import ASSETS
    path = ASSETS / "collocations.json"
    if not path.is_file():
        path = ASSETS.parent.parent / "web" / path.name
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
        if not isinstance(data, dict) or data.get("version") != 1:
            return ()
        return tuple(row for row in data["items"] if row["kind"] in KIND_LABEL and
                     all(isinstance(row[k], str) and row[k].strip()
                         for k in ("expr", "common", "examMeaning", "example")))
    except (OSError, ValueError, KeyError, TypeError):
        return ()


TOKEN = re.compile(r"[A-Za-z0-9_]+(?:['’-][A-Za-z0-9_]+)*")


@lru_cache(maxsize=1)
def _index():
    index = {}
    for row in blocks():
        parts = row["expr"].lower().split()
        gap = parts.index("...") if "..." in parts else -1
        index.setdefault(parts[0], []).append((parts, gap, row))
    return index


def _match_length(tokens, i, parts, gap):
    for skip in range(1, 6 if gap >= 0 else 2):
        size = len(parts) + skip - 1
        if i + size > len(tokens):
            break
        for j in range(1, size):
            token = tokens[i + j]
            if not re.fullmatch(r"[ \t]+", token.string[tokens[i + j - 1].end():token.start()]):
                break
            if 0 <= gap <= j < gap + skip:
                if not token[0][0].isalpha():
                    break
            elif token[0].lower() != parts[j - skip + 1 if 0 <= gap < j else j]:
                break
        else:
            return size
    return 0


def block_matches(text, exam=None):
    """Leftmost longest non-overlapping matches; return QTextCursor (UTF-16) spans."""
    index = _index()
    tokens = list(TOKEN.finditer(text))
    prev = units = i = 0
    while i < len(tokens):
        size, hit = 0, None
        for parts, gap, row in index.get(tokens[i][0].lower(), ()):
            if exam and exam not in row.get("exams", ()):
                continue
            n = _match_length(tokens, i, parts, gap)
            if n > size:
                size, hit = n, row
        if hit:
            start, end = tokens[i].start(), tokens[i + size - 1].end()
            left = units + len(text[prev:start].encode("utf-16-le")) // 2
            prev = end
            units = left + len(text[start:end].encode("utf-16-le")) // 2
            yield left, units, hit
        i += size or 1
