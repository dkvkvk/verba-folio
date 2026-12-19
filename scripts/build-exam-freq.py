"""Build a deterministic, offline concordance from build-web-content.py's local output."""
import argparse
from collections import Counter, defaultdict
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
EXAMS = ("cet4", "cet6", "kaoyan")
TOKEN = re.compile(r"\b[A-Za-z]{3,}\b")
STOP = set("""the and for was were are being been that this these those than from into has had have
with not just they you your she her his him its nor but how why who what where which when about
there their theirs them also than may can cannot will could should would shall must did does doing
done all some many other each any more much most such our out only here then very well get gets got
own over under before after too off two one even still now both another because yet make made take
use used using say said like think know see way new time would really things people something first
therefore might whether while through always never often less once three every any good question
questions following according passage answer answers paragraph author speaker conversation woman
man section directions choose words word write part correct reading following listen text line
best read given blank blanks numbered letter sheet statements statement options appropriate""".split())
IRREGULAR = dict(zip("children women men lives feet mice studies better worse went taken seen written grew bought found brought gave thought".
                     split(), "child woman man life foot mouse study good bad go take see write grow buy find bring give think".split()))


def lemma(word, lexicon):
    word = word.lower()
    if word in IRREGULAR:
        return IRREGULAR[word]
    for suffix, endings in (("ies", ("y",)), ("ied", ("y",)), ("ing", ("", "e")), ("ed", ("", "e")),
                            ("es", ("", "e")), ("s", ("",))):
        if word.endswith(suffix) and not word.endswith(("ss", "ous", "is")):
            base = word[:-len(suffix)]
            for guess in [base + tail for tail in endings] + ([base[:-1]] if base[-2:-1] == base[-1:] else []):
                if guess in lexicon and len(guess) >= 3:
                    return guess
    return word


def dictionary(folder):
    words = {}
    # First matching dictionary wins. WindowsPath orders filenames without case,
    # which would give common5000 priority over several pinned dictionaries.
    for path in sorted(folder.glob("*.json"), key=lambda p: p.name):
        for row in json.loads(path.read_text(encoding="utf-8-sig")):
            term = (row.get("name") or "").strip().lower()
            translations = row.get("trans") or []
            gloss = "；".join(t for t in translations if isinstance(t, str)) if isinstance(translations, list) else ""
            meaning = re.sub(r"\s+", " ", gloss).strip()
            if len(meaning) > 48:
                meaning = meaning[:24] + re.split(r"[；;]", meaning[24:48])[0] + "…"
            if TOKEN.fullmatch(term) and meaning:
                words.setdefault(term, (meaning, row.get("usphone") or "", row.get("ukphone") or ""))
    return words


def corpus(paper):
    # A shared option bank is serialized once per question. Count it once per paper.
    seen = set()
    for text in (paper["passage"], paper["transcript"], *(q["stem"] for q in paper["questions"]),
                 *(t["prompt"] for t in paper["tasks"]),
                 *(o[3:] for q in paper["questions"] for o in q["options"])):
        for line in text.splitlines():
            line = " ".join(line.split())
            if line and line not in seen and not line.lower().startswith("directions:"):
                seen.add(line)
                yield from re.split(r"(?<=[.!?])\s+(?=[A-Z])", line)


def excerpt(sentence, pos):
    if len(sentence) <= 155:
        return sentence
    start = max(0, min(pos - 64, len(sentence) - 155))
    if start:
        start = sentence.rfind(" ", 0, start) + 1
    end = start + 155
    if end < len(sentence):
        end = max(pos + 1, sentence.rfind(" ", start, end))
    return ("…" if start else "") + sentence[start:end] + ("…" if end < len(sentence) else "")


def build(papers, lexicon, limit):
    freq, examples = defaultdict(Counter), {}
    for paper in papers:
        key = paper["paper_key"]
        date = re.search(r"(?:19|20)\d\d(?:-\d\d\b)?", key)[0]
        for sentence in corpus(paper):
            for match in TOKEN.finditer(sentence):
                raw = match[0].lower()
                term = lemma(raw, lexicon)
                if raw in STOP or term in STOP or term not in lexicon:
                    continue
                freq[term][date] += 1
                if len(sentence) >= 35 and not re.search(r"_{2,}", sentence):
                    priority = (date, 45 <= len(sentence) <= 155, sentence.endswith((".", "!", "?")))
                    if term not in examples or priority > examples[term][0]:
                        examples[term] = (priority, key, excerpt(sentence, match.start()))
    result = []
    for term in sorted(examples, key=lambda w: (-sum(freq[w].values()), w))[:limit]:
        priority, key, sentence = examples[term]
        meaning, us, uk = lexicon[term]
        hits = dict(sorted(freq[term].items(), reverse=True))
        result.append(dict(term=term, meaning=meaning, usphone=us, ukphone=uk, count=sum(hits.values()),
                           years=hits, paper_key=key, year=priority[0], example=sentence))
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--content", type=Path, default=ROOT / "web/content")
    parser.add_argument("--output", type=Path, default=ROOT / "web/exam-freq.json")
    parser.add_argument("--limit", type=int, default=1500)
    args = parser.parse_args()
    lexicon = dictionary(args.content / "dicts")
    papers = [json.loads(p.read_text(encoding="utf-8")) for p in sorted((args.content / "papers").glob("*.json"))]
    counts = Counter(p["exam"] for p in papers)
    print("Papers:", counts, "dictionary:", len(lexicon))
    print("Corpus rows:", sum(len(p["questions"]) for p in papers), "objective,",
          sum(len(p["tasks"]) for p in papers), "writing and translation")
    print("Partial graduate papers:", sum(p["exam"] == "kaoyan" and len(p["questions"]) < 45 for p in papers))
    if counts != {"cet4": 46, "cet6": 76, "kaoyan": 46} or len({p["paper_key"] for p in papers}) != 168:
        raise ValueError("Expected the complete, distinct 168-paper corpus")
    index = {}
    for exam in EXAMS:
        group = [p for p in papers if p["exam"] == exam]
        entries = build(group, lexicon, args.limit)
        if len(entries) != args.limit:
            raise ValueError(f"Not enough terms for {exam}")
        index[exam] = entries
        print(exam, len(entries), entries[0], entries[-1]["count"])
        print("Sections:", Counter(tuple(sorted(Counter(q["section"] for q in p["questions"]).items())) for p in group))
        print("Tasks:", Counter(tuple(t["type"] for t in p["tasks"]) for p in group))
    data = (json.dumps(index, ensure_ascii=False, separators=(",", ":")) + "\n").encode()
    print("Bytes:", len(data))
    if len(data) > 3 * 1024 * 1024:
        raise ValueError("Index exceeds 3 MiB budget")
    args.output.write_bytes(data)


if __name__ == "__main__":
    main()
