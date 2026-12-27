const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

global.window = globalThis;
for (const file of ["vocab-core", "vocab-audio", "ambient-audio", "focus-timer", "highlights", "vocab-library",
  "listening", "cache-lru", "web-content", "date-field", "workbench-reading"]) {
  require("../web/" + file + ".js");
}
const core = VerbaVocabCore;
require("../web/study-tools.js");

test("drills filter exams, pending mistakes and objective types, then rank all attempts", () => {
  const rows = ["cet4:cloze:1", "cet6:reading1:2", "kaoyan:matching:3", "cet4:writing:4"].map((uid, i) =>
    ({ uid, exam: uid.split(":")[0], answer: "C", options: i === 3 ? [] : ["C."], resolved: i === 0 }));
  const attempts = [1, 0, 0, 2, 3].map((i, n) => ({ uid: rows[i].uid, chosen: "A", is_correct: 0, submitted_at: n + 1 }));
  const select = options => VerbaStudyTools.selectDrill(rows, { attempts }, {}, options);
  assert.deepEqual(select({ count: 1 }), [rows[0]]);
  assert.deepEqual(select({ order: "久未复习优先" }), [rows[1], rows[0], rows[2]]);
  assert.deepEqual(select({ order: "仅待攻克错题", types: ["选词填空", "仔细阅读"] }), [rows[1]]);
  assert.deepEqual(select({ exam: "kaoyan" }), [rows[2]]);
  assert.deepEqual(select({ exam: "cet4", types: ["听力"] }), []);
});

test("90 local dates aggregate replicas, native sessions, actual answers, drafts and focus", () => {
  const now = new Date(2026, 0, 2, 12);
  const days = VerbaStudyTools.activityDays({
    vocab_study: { daily_stats: { "2026-01-02": { a: { words: 3, focus_minutes: 5 }, b: { reviews: 2 } } } },
    study: { sessions: [{ submitted_at: "2026-01-02 12:03:00", result_json: '{"correct":1,"wrong":1}' }] },
  }, { attempts: [{ chosen: "A", is_correct: 1, submitted_at: +now / 1000 }, { chosen: "", submitted_at: +now / 1000 }],
    compositions: [{ draft: "hi 你", updated_at: +now / 1000 }] }, now);
  assert.equal(days.length, 90);
  assert.equal(days[0].day, "2025-10-05");
  const { words, answers, chars, minutes, correct, level } = days.at(-1);
  assert.deepEqual([words, answers, chars, minutes, correct, level], [5, 3, 3, 5, 2, 2]);
});

test("weekly Markdown uses seven days and recorded vocabulary transitions", () => {
  const now = new Date(2026, 11, 12, 12), stamp = +now / 1000;
  const report = VerbaStudyTools.weeklyMarkdown(VerbaStudyTools.activityDays({
    vocabulary: [{ added_at: stamp, stage: 3, mastered_at: stamp }, { updated_at: stamp }],
  }, { attempts: [{ uid: "cet4:cloze:1", chosen: "B", is_correct: 0, submitted_at: stamp }],
    compositions: [{ updated_at: stamp, draft: "essay", selfScore: 8 }, { updated_at: stamp - 7 * 86400, draft: "old", selfScore: 2 }] }, now));
  for (const part of ["# 备考周报", "活跃 1 / 7", "正确率 0%", "选词填空 1 题", "平均自评 8.0", "新增词汇 1", "掌握词汇 1", "下周建议"]) assert.ok(report.includes(part), part);
});

test("practice sections partition questions and tasks by passage and recognize compact options", () => {
  const { practiceSections, optionLayout } = VerbaWorkbenchReading;
  const reading1 = { section_id: "reading1-text_1", uid: "21" };
  const reading2 = { section_id: "reading1-text_2", uid: "26" };
  const essay = { section_id: "writing", uid: "51" };
  const parts = practiceSections({
    sections: [{ id: "reading1-text_1" }, { id: "reading1-text_2" }, { id: "writing" }],
    questions: [reading1, reading2], tasks: [essay],
  });
  assert.deepEqual(parts.map(({ questions, tasks }) => [questions, tasks]), [
    [[reading1], []], [[reading2], []], [[], [essay]],
  ]);
  assert.equal(optionLayout({ options: ["A. word", "B. word", "C. word", "D. word"] }), "single");
  assert.equal(optionLayout({ options: ["A. at", "B. on", "C. above", "D. about", "E. out", "F. of"] }), "chips");
  assert.equal(optionLayout({ options: [..."ABCDEFGHIJKLMNOP"] }), "letters");
  assert.equal(optionLayout({ qtype: "match", options: [..."ABCDEF"].map((letter) => letter + ". 对应段落") }), "letters");
  assert.equal(optionLayout({ options: [..."ABCDEF"].map((letter) => letter + ". A long answer with many distinct words") }), "single");
});

test("listening manifest covers all source keys with verified metadata", () => {
  const json = (name) => JSON.parse(readFileSync(join(__dirname, "..", name), "utf8"));
  const tracks = json("web/listening-manifest.json").tracks;
  const catalog = json("native/ListeningCatalog.json");
  assert.equal(Object.keys(tracks).length, 76);
  assert.deepEqual(Object.keys(tracks).sort(), Object.keys(catalog).sort());
  assert.equal(new Set(Object.values(tracks).map(({ filename }) => filename)).size, 76);
  for (const [key, track] of Object.entries(tracks)) {
    assert.equal(track.bytes, catalog[key].bytes);
    assert.equal(track.sha256, catalog[key].sha256);
    assert.ok(Number.isFinite(track.duration) && track.duration > 0);
    assert.ok(track.url.endsWith("/" + track.filename));
  }
});

function offlineCaches() {
  const scope = "https://example.test/practice/";
  const stores = new Map();
  const state = { failure: "", writes: 0 };
  const storage = { async open(name) {
    const metadata = name.startsWith("verba-folio-lru:");
    function check(operation) {
      if (state.failure === (metadata ? "index:" : "asset:") + operation) {
        throw new DOMException("simulated storage failure", "QuotaExceededError");
      }
    }
    check("open");
    if (!stores.has(name)) stores.set(name, new Map());
    const entries = stores.get(name);
    const id = key => new URL(key, scope).href;
    return {
      keys: async () => [...entries.keys()],
      match: async key => { check("match"); return entries.get(id(key))?.clone(); },
      put: async (key, value) => {
        check("put");
        if (metadata) state.writes++;
        entries.set(id(key), value);
      },
      delete: async key => entries.delete(id(key)),
    };
  } };
  return {
    state,
    open: (kind, budget) => VerbaCache.open(kind, scope, budget, storage),
    index: async kind => (await storage.open("verba-folio-lru:" + scope)).match("./.cache-" + kind),
    damage: kind => stores.get("verba-folio-lru:" + scope).set(scope + ".cache-" + kind, Response.json([[scope + "a", -20]])),
  };
}

for (const operation of ["open", "match", "put"]) {
  test("offline paper and audio remain available when LRU cannot " + operation, async () => {
    const { open, state } = offlineCaches();
    const content = await open("content"), audio = await open("listening");
    const paper = { paper_key: "test", exam: "cet4", title: "fixture", count: 1, passage: "saved", questions: [], tasks: [] };
    await content.put("./content/papers-index.json", Response.json([paper]));
    await content.put("./content/papers/test.json", Response.json(paper));
    await audio.put("one.m4a", new Response("saved"));
    await audio.put("two.m4a", new Response("another"));
    state.failure = "index:" + operation;
    let requests = 0;
    const app = VerbaWebContent.create({ enabled: true, cache: () => open("content"),
      fetchAsset: async () => { requests++; throw new Error("offline"); } });
    assert.equal((await app.loadIndex()).length, 1);
    assert.equal((await app.loadPaper("test", true)).passage, "saved");
    assert.equal(requests, 0);
    const recordings = await open("listening");
    assert.equal(await (await recordings.match("one.m4a")).text(), "saved");
    assert.equal(await recordings.match("missing.m4a"), undefined);
    state.failure = "asset:match";
    await assert.rejects(recordings.match("one.m4a"), { name: "QuotaExceededError" });
    state.failure = "asset:put";
    await assert.rejects(recordings.put("new.m4a", new Response("new")), { name: "QuotaExceededError" });
    state.failure = "";
    assert.equal(await (await recordings.match("one.m4a")).text(), "saved");
    assert.equal(await recordings.match("new.m4a"), undefined);
  });
}

test("malformed recency data is restored from actual bytes before a hot hit skips a write", async () => {
  const { open, index, damage } = offlineCaches();
  const cache = await open("content", { count: 8, bytes: 4 });
  await cache.put("a", new Response("abc"));
  damage("content");
  assert.equal(await (await cache.match("a")).text(), "abc");
  assert.equal((await (await index("content")).json())[0][1], 3);
  await cache.put("b", new Response("xyz"));
  assert.equal(await cache.match("a"), undefined);
  assert.equal(await (await cache.match("b")).text(), "xyz");
});

test("repeated hits on the most recent item skip index writes without weakening eviction", async () => {
  const { open, state } = offlineCaches();
  const cache = await open("content", { count: 2, bytes: 8 });
  await cache.put("a", new Response("aaa"));
  await cache.put("b", new Response("bbb"));
  state.writes = 0;
  for (let i = 0; i < 100; i++) await cache.match("b");
  assert.equal(state.writes, 0);
  await cache.match("a");
  assert.equal(state.writes, 1);
  await cache.put("c", new Response("ccc"));
  assert.equal(await cache.match("b"), undefined);
  const smaller = await open("content", { count: 2, bytes: 4 });
  assert.equal(await (await smaller.match("c")).text(), "ccc");
  assert.equal(await smaller.match("a"), undefined);
});

test("paper catalog requests only the selected paper, caches it and handles an absent build", async () => {
  const saved = new Map();
  const requests = [];
  const card = { paper_key: "2025-12-1", exam: "cet6", title: "六级真题", count: 1 };
  const paper = { ...card, passage: "Text", questions: [{ uid: "1" }], tasks: [] };
  const indexPath = "./content/papers-index.json";
  const paperPath = "./content/papers/2025-12-1.json";
  const options = { enabled: true, cache: async () => ({
    match: async (path) => saved.get(path)?.clone(), put: async (path, response) => saved.set(path, response),
  }), fetchAsset: async (path) => {
    requests.push(path);
    return Response.json(path === indexPath ? [card] : paper);
  } };
  const store = VerbaWebContent.create(options);
  assert.deepEqual(await store.loadIndex(), [card]);
  assert.deepEqual(requests, [indexPath]);
  assert.equal(store.get(card.paper_key).online, true);
  await assert.rejects(store.loadPaper("../bad"));
  const job = store.loadPaper(card.paper_key);
  assert.equal(store.loadPaper(card.paper_key), job);
  assert.deepEqual(await job, paper);
  assert.deepEqual(requests, [indexPath, paperPath]);
  const offline = VerbaWebContent.create({ ...options, fetchAsset: async () => { throw Error("offline"); } });
  assert.deepEqual(await offline.loadIndex(), [card]);
  assert.deepEqual(await offline.loadPaper(card.paper_key, true), paper);
  assert.deepEqual(await VerbaWebContent.create({ ...options, enabled: false }).loadIndex(), []);
  const missing = VerbaWebContent.create({ enabled: true, cache: async () => null,
    fetchAsset: async () => new Response(null, { status: 404 }) });
  assert.deepEqual(await missing.loadIndex(), []);
});

test("self-host updates and rollback reuse only unchanged cached papers", async () => {
  const saved = new Map(), requests = [];
  const cache = async () => ({
    match: async path => saved.get(path)?.clone(),
    put: async (path, data) => saved.set(path, data),
  });
  async function release(version, disconnected = false) {
    const rows = ["edited", "unchanged"].map((key, i) => ({
      paper_key: key, exam: "cet6", count: 1, title: key, contentRevision: i ? "stable" : version,
    }));
    const store = VerbaWebContent.create({ enabled: true, indexRevision: version, cache, fetchAsset: async url => {
      assert.ok(!disconnected);
      requests.push(url);
      if (url.includes("papers-index")) return Response.json(rows);
      const row = rows.find(item => url.includes("/" + item.paper_key + ".json"));
      return Response.json({ ...row, questions: [], tasks: [], sections: [], passage: row.contentRevision });
    } });
    assert.deepEqual(await store.loadIndex(), rows);
    assert.equal((await store.loadPaper("edited", disconnected)).passage, version);
    assert.equal((await store.loadPaper("unchanged", disconnected)).passage, "stable");
  }
  await release("a");
  requests.length = 0;
  await release("b");
  assert.deepEqual(requests, ["./content/papers-index.json?v=b", "./content/papers/edited.json?v=b"]);
  await release("b", true);
  await release("a", true);
});

test("reviewing old cached questions does not prevent fetching their sectioned version", async () => {
  const row = { paper_key: "paper", title: "Test", exam: "cet6", count: 1 };
  const old = { ...row, passage: "", tasks: [], questions: [{ uid: "q" }] };
  const updated = { ...old, sections: [] };
  const requests = [];
  const store = VerbaWebContent.create({ enabled: true, revision: "sections-1", cache: async () => ({
    match: async (path) => path.endsWith("/paper.json") ? Response.json(old) : undefined,
    put: async () => {},
  }), fetchAsset: async (path) => {
    requests.push(path);
    return Response.json(path.includes("papers-index") ? [row] : updated);
  } });
  await store.loadIndex();
  assert.deepEqual(await store.loadPaper(row.paper_key, true), old);
  assert.equal(store.get(row.paper_key).online, true);
  assert.deepEqual(store.get(row.paper_key).questions, old.questions);
  assert.deepEqual(await store.loadPaper(row.paper_key), updated);
  assert.deepEqual(requests, ["./content/papers-index.json", "./content/papers/paper.json?v=sections-1"]);
  assert.equal(store.get(row.paper_key).online, undefined);
});

test("the date field displays Chinese labels and saves validated ISO dates and clearing", () => {
  const { markup, bind } = VerbaDateField;
  assert.match(markup("sprint-date", "", String), /选择年 \/ 月 \/ 日/);
  assert.match(markup("sprint-date", "2026-12-19", String), /2026 年 12 月 19 日/);
  const label = {};
  const input = new EventTarget();
  input.parentElement = { querySelector: () => label };
  input.validity = { valid: true };
  let opened = false;
  input.showPicker = () => { opened = true; };
  const saved = [];
  bind(input, (value) => saved.push(value));
  input.dispatchEvent(new Event("click"));
  assert.equal(opened, true);
  input.value = "2026-01-02";
  input.dispatchEvent(new Event("change"));
  assert.equal(label.textContent, "2026 年 1 月 2 日");
  input.validity.valid = false;
  input.dispatchEvent(new Event("change"));
  input.validity.valid = true;
  const clear = new Event("keydown");
  clear.key = "Delete";
  input.dispatchEvent(clear);
  assert.deepEqual(saved, ["2026-01-02", ""]);
  assert.equal(label.textContent, "选择年 / 月 / 日");
});

test("spelling feedback aligns insertions, omissions and swaps without marking an unfinished suffix", () => {
  const mismatches = (expected, typed, options) =>
    core.spellingDifference(expected, typed, options).filter((row) => row.kind !== "match");
  assert.deepEqual(mismatches("quiet", "qiuet"), [{ kind: "swap", expected: "ui", attempted: "iu" }]);
  assert.deepEqual(mismatches("essay", "esay"), [{ kind: "missing", expected: "s", attempted: "" }]);
  assert.deepEqual(mismatches("essay", "esssay"), [{ kind: "extra", expected: "", attempted: "s" }]);
  assert.deepEqual(mismatches("American", "american"), []);
  assert.deepEqual(mismatches("American", "amerx", { partial: true }), [{ kind: "replace", expected: "i", attempted: "x" }]);
  const exercise = new core.SpellingRound([{ term: "essay" }]);
  assert.equal(exercise.input("中文").type, "ime");
  assert.equal(exercise.phase, "typing");
});

test("indexed shape lookup matches the plain lookup across twelve books and duplicate terms", () => {
  const candidates = Array.from({ length: 5400 }, (_, index) => {
    const letters = index.toString(26).replace(/[0-9a-p]/g, (letter) => String.fromCharCode(97 + parseInt(letter, 26)));
    return { term: letters.padStart((index % 8) + 3, "v"), book_id: "book-" + (index % 12) };
  });
  candidates.push(...["from", "form", "foam", "forum", "reform", "frog", "xxx", "american", "americans", "america"]
    .map((term) => ({ term, meaning: "" })), { term: "FoRm", meaning: "形式" });
  const index = core.shapeIndex(candidates);
  for (const term of ["from", "form", "frog", "american", "xxx", "vvvvvd", "vvap", "two words"]) {
    assert.deepEqual(core.similarWords(term, index, 20), core.similarWords(term, candidates, 20));
  }
  const form = core.similarWords("from", index, 20).find((row) => core.wordKey(row.term) === "form");
  assert.equal(form?.meaning, "形式");
});

test("review filters distinguish due-now, later today, future date, stage and a tagged queue", () => {
  const now = new Date(2026, 11, 10, 12).getTime() / 1000;
  const day = (offset, hour) => new Date(2026, 11, 10 + offset, hour).getTime() / 1000;
  const cards = [
    { term: "backlog", due: day(-1, 0), stage: 2 },
    { term: "right now", due: now, tags: ["高频"] },
    { term: "late today", due: day(0, 23), stage: 4, tags: ["高频"] },
    { term: "tomorrow", due: day(1, 0), stage: 4 },
    { term: "out of range", due: day(7, 0) },
  ];
  const terms = (filters) => core.reviewQueue(cards, filters, now).map((card) => card.term);
  assert.deepEqual(terms({}), ["backlog", "right now"]);
  assert.deepEqual(terms({ tag: "高频" }), ["right now"]);
  assert.deepEqual(terms({ day: "2026-12-10", tag: "高频" }), ["right now", "late today"]);
  assert.deepEqual(terms({ day: "2026-12-11" }), ["tomorrow"]);
  assert.deepEqual(terms({ stage: "familiar" }), ["late today", "tomorrow"]);
  assert.deepEqual(terms({ day: "2026-12-17" }), []);
});

test("personal library index combines case-insensitive meaning, tags and source with stable row order", () => {
  const methods = VerbaVocabLibrary.methods({ core });
  const cards = [
    { term: "Read", meaning: "READ again", tags: ["高频"], contexts: [{ paper_key: "cet4-a" }] },
    { term: "reread", tags: ["高频"], contexts: [{ paper_key: "cet6-b" }] },
    { term: "repeat", meaning: "read again", contexts: [{ paper_key: "cet4-a" }] },
  ];
  const view = { ...methods, snapshot: { vocabulary: cards }, libraryQuery: "read", libraryTag: "", libraryPaper: "" };
  assert.deepEqual(view.filteredLibrary(), cards);
  const original = view.personalIndex();
  view.libraryTag = "高频";
  view.libraryPaper = "cet4-a";
  assert.deepEqual(view.filteredLibrary(), cards.slice(0, 1));
  assert.equal(view.personalIndex(), original);
  view.snapshot.vocabulary = cards.slice(1);
  assert.deepEqual(view.filteredLibrary(), []);
  assert.notEqual(view.personalIndex(), original);
});

test("overlapping highlights keep the newest applicable mark and cover the complete text span", () => {
  const passage = "the original article has many sentences. ".repeat(440);
  const rows = Array.from({ length: 76 }, (_, index) => {
    const start = index * 170;
    const end = start + 420;
    return { id: "mark-" + index, start, end, text: passage.slice(start, end), color: "green", updated_at: index };
  });
  rows.push({ ...rows[5], id: "bad", text: "does not match the original", updated_at: 250 });
  const pieces = VerbaHighlights.segments(passage, rows);
  assert.equal(pieces.map((piece) => piece.text).join(""), passage);
  let offset = 0;
  for (const piece of pieces) {
    const end = offset + piece.text.length;
    for (let position = offset; position < end; position++) {
      const expected = rows.slice(0, -1).findLast((row) => row.start <= position && position < row.end);
      assert.equal(piece.highlight?.id, expected?.id);
    }
    offset = end;
  }
});

test("pronunciation uses the preloaded word at the requested speed and ignores an earlier media error", async () => {
  const created = [];
  const spoken = [];
  class Audio {
    constructor() { created.push(this); }
    load() { this.loads = (this.loads || 0) + 1; }
    pause() { this.paused = true; }
    removeAttribute() { this.src = ""; }
    play() { this.onplaying(); return Promise.resolve(); }
  }
  const platform = {
    Audio,
    SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } },
    speechSynthesis: { getVoices: () => [{ lang: "en-US", localService: true }], speak: (voice) => spoken.push(voice), cancel() {} },
  };
  const player = new VerbaPronunciation(() => {}, platform);
  player.speak("echo");
  const obsolete = created[0].onerror;
  player.preload("river");
  player.speak("river", "us", false, 0.75);
  assert.equal(created.length, 2);
  assert.equal(created[0].paused, true);
  assert.equal(created[1].loads, 1);
  assert.equal(created[1].playbackRate, 0.75);
  obsolete();
  assert.deepEqual(spoken, []);
  player.speakSentence("The river is quiet.", "us", 0.75);
  assert.deepEqual(spoken.map(({ text, rate }) => [text, rate]), [["The river is quiet.", 0.75]]);
  player.stop();
});

test("ambient playback sustains crossfades and suspends only when playback stays stopped", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let finishSuspending;
  let suspensionCalls = 0;
  let resumeCalls = 0;
  const node = () => ({ connect() {}, disconnect() {} });
  const ramps = [];
  class AudioContext {
    state = "running";
    currentTime = 2;
    destination = node();
    createBuffer(_channels, length) { return { getChannelData: () => new Float32Array(length) }; }
    createBiquadFilter() { return { ...node(), frequency: {}, Q: {} }; }
    createGain() {
      return { ...node(), gain: { setValueAtTime() {}, cancelAndHoldAtTime() {},
        linearRampToValueAtTime(value, at) { ramps.push([value, at]); } } };
    }
    createBufferSource() { return { ...node(), start() {}, stop() {} }; }
    suspend() {
      suspensionCalls++;
      return new Promise((resolve) => { finishSuspending = () => { this.state = "suspended"; resolve(); }; });
    }
    async resume() { resumeCalls++; this.state = "running"; }
  }
  const audio = new VerbaAmbientAudio.AmbientAudio({ AudioContext });
  assert.equal(await audio.play("rain"), true);
  assert.equal(await audio.play("wind"), true);
  t.mock.timers.tick(1000);
  assert.equal(suspensionCalls, 0);
  audio.stop();
  t.mock.timers.tick(359);
  await Promise.resolve();
  assert.equal(suspensionCalls, 0);
  t.mock.timers.tick(1);
  await Promise.resolve();
  assert.equal(suspensionCalls, 1);
  const resume = audio.play("cafe");
  assert.equal(resumeCalls, 0);
  finishSuspending();
  assert.equal(await resume, true);
  assert.equal(resumeCalls, 1);
  assert.equal(audio.playing, "cafe");
  assert.ok(ramps.some(([value, at]) => value === 0 && at > 2));
});
