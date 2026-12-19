const assert = require("node:assert/strict");
const test = require("node:test");
global.window = globalThis;
for (const file of ["vocab-core", "study-tools", "vocab-study", "mistake-tags",
  "workbench-reading", "sample-papers", "smart-round"]) require("../web/" + file + ".js");
const { plan, summary } = VerbaSmartRound;
const paper = VERBA_SAMPLE_PAPERS[0];
const [first, second] = paper.questions;
const attempt = (uid, submitted_at) => ({ uid, submitted_at, chosen: "A", is_correct: 0 });
const records = { attempts: [], compositions: [] };
function round(patch = {}, random = () => 0) {
  return plan({ minutes: 15, due: [], exam: "cet6", mistakes: [], records, papers: [paper], ...patch }, random);
}

test("10/15/20 minute rounds cap the due queue and the oldest pending mistakes, without mutating inputs", () => {
  const cards = Array.from({ length: 18 }, (_, i) => ({ term: String(i), due: 18 - i }));
  const due = VerbaVocabCore.reviewQueue(cards, {}, 16);
  const mistakes = Array.from({ length: 6 }, (_, i) => ({ ...first, uid: "m" + i, resolved: i === 5 }));
  const attempts = mistakes.map(({ uid }, i) => attempt(uid, 50 - i));
  const original = structuredClone({ due, mistakes, attempts });
  for (const [minutes, words, count] of [[10, 5, 2], [15, 10, 3], [20, 15, 4]]) {
    const result = round({ minutes, due, mistakes, records: { ...records, attempts } });
    assert.equal(result.words.length, words);
    assert.deepEqual(result.words.map(w => w.due), Array.from({ length: words }, (_, i) => i + 1));
    assert.deepEqual(result.errors.map(row => row.uid), ["m4", "m3", "m2", "m1"].slice(0, count));
  }
  assert.deepEqual({ due, mistakes, attempts }, original);
});

test("top cause counts only playable pending mistakes and uses age to break ties", () => {
  const mistakes = ["old", "native", "first", "second", "cleared", "missing"]
    .map(uid => ({ ...first, uid, resolved: uid === "cleared", options: uid === "missing" ? [] : first.options }));
  const tags = (uid, cause) => ({ uid, tags: [cause] });
  const mistakeTags = { old: tags("old", "location"), first: tags("first", "syntax"), second: tags("second", "syntax"),
    missing: tags("missing", "location"), cleared: tags("cleared", "location"),
    native: { uid: "native", deleted: true, tags: [] } };
  const attempts = [attempt("old", 1), attempt("first", 9), attempt("second", 8), attempt("missing", 2), attempt("cleared", 3)];
  const native = { wrong_book: [{ uid: "native", last_wrong_at: "2026-01-01 00:00:00" }] };
  const result = round({ mistakes, records: { ...records, mistakeTags, attempts }, native });
  assert.equal(result.cause.id, "syntax");
  assert.deepEqual(result.errors.map(row => row.uid), ["second", "first", "old"]);
  const nativeOnly = round({ mistakes, native });
  assert.deepEqual(nativeOnly.errors.map(row => row.uid), ["native"]);
});

test("latest unfinished draft beats an active paper and ignores submitted or self-assessed drafts", () => {
  const compositions = [{ uid: "first", updated_at: 1 }, { uid: "recent", updated_at: 3 },
    { uid: "done", updated_at: 4, completed_at: 4 }, { uid: "graded", updated_at: 5, selfScore: 0 }]
    .map(row => ({ ...row, draft: "An idea." }));
  const result = round({ records: { compositions, attempts: [attempt(first.uid, 1)] } });
  assert.equal(result.main.draft.uid, "recent");
});

test("resume only the unanswered items of the most recent reading section, then recommend a fresh section", () => {
  const part = (q, id) => ({ ...q, uid: id + q.uid, section: "reading1", section_id: id });
  const questions = ["p1", "p2", "p3"].flatMap(id => paper.questions.map(q => part(q, id)));
  const papers = [{ ...paper, questions }];
  const attempts = [attempt("p1" + first.uid, 1), attempt("p2" + first.uid, 2)];
  const choose = () => round({ papers, records: { ...records, attempts } }).main;
  assert.equal(choose().resume, true);
  assert.deepEqual(choose().rows.map(q => q.uid), ["p2" + second.uid]);
  attempts.push(attempt("p1" + second.uid, 3), attempt("p2" + second.uid, 4));
  assert.equal(choose().rows[0].section_id, "p3");
});

test("no due cards uses exam-specific polysemy without replacement; an empty offline library still offers a sample", () => {
  const chunks = require("../web/collocations.json").items;
  const { words } = round({ chunks, minutes: 10 });
  assert.equal(new Set(words.map(w => w.term)).size, 5);
  for (const word of words) assert.ok(chunks.some(c => c.expr === word.term && c.kind === "polysemy" && c.exams.includes("cet6")));
  const empty = round();
  assert.deepEqual(empty.words, []);
  assert.deepEqual(empty.errors, []);
  assert.equal(empty.main.rows[0].paper_key, paper.paper_key);
});

test("unseen polysemy skips existing cards and duplicate entries", () => {
  const entry = expr => ({expr, kind: "polysemy", exams: ["cet6"], examMeaning: "用法"});
  const chunks = ["Address", "issue", "ISSUE", "work"].map(entry);
  assert.deepEqual(round({chunks, known: ["address"]}).words.map(card => card.term), ["issue", "work"]);
  assert.throws(() => round({minutes: 9}), RangeError);
});

test("summary counts only objective attempts and never presents a false zero score", () => {
  assert.equal(summary({ elapsed: 123000, words: 5, answered: 3, correct: 2 }), "用时 02:03 · 温故 5 词 · 客观题正确率 67%（2/3）");
  assert.match(summary({ elapsed: 1000, words: 10, answered: 0, correct: 0 }), /正确率 —$/);
});
