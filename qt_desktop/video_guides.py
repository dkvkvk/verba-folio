"""Bilibili v1 index and wire protocol. No URL provided by a user is ever opened."""
from functools import lru_cache
import re
from urllib.parse import quote

from runtime import ASSETS, EXAMS, exam_of, paper_title, read_json, section_title

BV = re.compile(r"BV[0-9A-Za-z]{10}")
VIDEO = re.compile(r"https://(?:www|m)\.bilibili\.com/video/(BV[0-9A-Za-z]{10})/?(?:\?([^#]*))?(?:#.*)?")
TIME = re.compile(r"(?:([0-9]{1,6})h)?(?:([0-9]{1,6})m)?(?:([0-9]{1,6})s)?")


def parse_video(source):
    text = source.strip()
    if re.match(r"^(?:https?://)?b23\.tv(?:/|$)", text, re.I):
        raise ValueError("短链接无法直接绑定，请在 B 站复制含 BV 号的完整链接。")
    if BV.fullmatch(text):
        return {"bvid": text, "p": 1, "t": 0}
    match = VIDEO.fullmatch(text)
    if not match or len(text) > 4096 or re.search(r"[\s\\\x00-\x1f\x7f]", text):
        raise ValueError("请输入 BV 号或完整的 B 站 HTTPS 视频链接。")
    args = {}
    for pair in (match[2] or "").split("&"):
        key, sep, value = pair.partition("=")
        if key in ("p", "t"):
            if key in args or not sep:
                raise ValueError("分集或时间参数有误。")
            args[key] = value
    p, t = args.get("p", "1"), args.get("t", "0")
    duration = TIME.fullmatch(t)
    seconds = int(t) if re.fullmatch("[0-9]{1,6}", t) else -1
    if t and duration:
        h, m, s = (int(part or 0) for part in duration.groups())
        seconds = h * 3600 + m * 60 + s
    if not re.fullmatch("[0-9]{1,4}", p) or not 1 <= int(p) <= 1000 or not 0 <= seconds <= 86400:
        raise ValueError("分集须为 1–1000，起点须为 0–86400 秒或 1h2m3s 格式。")
    return {"bvid": match[1], "p": int(p), "t": seconds}


def _clean(s, limit):
    return (isinstance(s, str) and not re.search(r"[\x00-\x1f\x7f\ud800-\udfff]", s)
            and len(s.encode("utf-16-be")) <= limit * 2)


def normalize_clip(raw):
    if not isinstance(raw, dict) or not isinstance(raw.get("bvid"), str) or not BV.fullmatch(raw["bvid"]):
        return None
    result = {"bvid": raw["bvid"]}
    for key, low, high in (("p", 1, 1000), ("t", 0, 86400)):
        n = raw.get(key, low)
        if type(n) not in (float, int) or not low <= n <= high or int(n) != n:
            return None
        result[key] = int(n)
    for key, limit in (("title", 200), ("uploader", 100)):
        if not _clean(raw.get(key, ""), limit):
            return None
        if raw.get(key):
            result[key] = raw[key]
    return result


def _record(raw):
    if not isinstance(raw, dict):
        return None
    key, stamp, deleted = (raw.get(k) for k in ("key", "updated_at", "deleted"))
    if (not _clean(key, 620) or not re.fullmatch(r"(?:[qp]:.+|s:[^:]+:.+)", key)
            or type(stamp) not in (int, float) or not 0 <= stamp <= 4102444800 or type(deleted) is not bool):
        return None
    clip = {} if deleted else normalize_clip(raw)
    if clip is not None:
        return {"key": key, "updated_at": stamp, "deleted": deleted, **clip}


def merge_links(rows, *, strict=False):
    def rank(row):
        return (row["updated_at"], row["deleted"], row.get("bvid", ""), row.get("p", 0), row.get("t", 0),
                row.get("title", "").encode("utf-16-be"), row.get("uploader", "").encode("utf-16-be"))
    result = {}
    for raw in rows if isinstance(rows, list) else [None]:
        row = _record(raw)
        if not row:
            if strict:
                raise ValueError("web_records.videoLinks 含无效记录。")
            continue
        key = row["key"].encode("utf-16-be")
        if key not in result or rank(row) > rank(result[key]):
            result[key] = row
    return [result[key] for key in sorted(result)]


@lru_cache(maxsize=1)
def load_index():
    bundled = ASSETS / "video-guides.json"
    return read_json(bundled if bundled.exists() else ASSETS.parents[1] / "web" / bundled.name, {})


def section_key(item):
    if item.get("section_id"):
        return item["section_id"]
    section, group = item.get("section", ""), item.get("group_key")
    if exam_of(item) == "kaoyan" and section.startswith("reading") and group:
        return f"{section}-{group}"
    return section


def scopes(item):
    paper, uid, part = item["paper_key"], item.get("uid"), section_key(item)
    return ([(f"q:{uid}", "本题")] if uid else []) + ([(f"s:{paper}:{part}", "本大题")] if part else []) + [
        (f"p:{paper}", "整卷")]


def resolve(item, rows, index):
    def lookup(obj, key):
        return obj.get(key) if isinstance(obj, dict) else None
    entry = lookup(lookup(index, "items"), item["paper_key"]) if lookup(index, "version") == 1 else None
    fallback = {"q": lookup(lookup(entry, "questions"), item.get("uid")),
                "s": lookup(lookup(entry, "sections"), section_key(item)), "p": lookup(entry, "paper")}
    personal = {r["key"]: r for r in rows if not r["deleted"]}
    for source, values in (("我的绑定", personal), ("讲解索引", fallback)):
        for key, label in scopes(item):
            clip = normalize_clip(values.get(key if values is personal else key[0]))
            if clip:
                return key, source + " · " + label, clip
    return None


def video_url(clip):
    return "https://www.bilibili.com/video/{bvid}/?p={p}&t={t}".format(**clip)


def search_url(item):
    words = [EXAMS.get(exam_of(item), ""), paper_title(item), section_title(item)]
    if item.get("q_no"):
        words.append(f"第{item['q_no']}题")
    return "https://search.bilibili.com/all?keyword=" + quote(" ".join(filter(None, words)) + " 真题讲解", safe="")
