// Offline, deterministic cases; the same archive is consumed by Python and Kotlin tests.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
global.window = globalThis;
for (const name of ["vocab-core", "vocab-study", "sync", "listening", "cache-lru", "highlights", "workbench-reading", "study-tools"]) {
  require("../web/" + name + ".js");
}

test("offline structure hints respect word boundaries, case, offsets and inert source text", () => {
  const source = "😀 <script>whoever WHO (aside); provided that —yes— unless";
  const hints = VerbaHighlights.structureRanges(source);
  assert.deepEqual(hints.map(h => source.slice(h.start, h.end)), ["WHO", "(aside)", ";", "provided that", "—yes—", "unless"]);
  assert.deepEqual(hints.map(h => h.kind), ["clause", "aside", "aside", "logic", "aside", "logic"]);
  const all = "that which who whom whose where when whether what although though whereas while however nevertheless therefore provided that unless";
  assert.equal(VerbaHighlights.structureRanges(all).length, 18);
  assert.equal(VerbaHighlights.structureRanges("otherwise whatever meanwhile").length, 0);
});

test("listening shortcuts skip typing, IME, browser modifiers, repeats and native controls", () => {
  for (const [key, action] of Object.entries({ " ": "toggle", "[": "a", "]": "b", R: "replay", ",": "back", ".": "forward" })) {
    assert.equal(VerbaListening.listeningKey({ key }), action);
    for (const property of ["altKey", "ctrlKey", "metaKey", "shiftKey", "defaultPrevented", "isComposing", "repeat"]) {
      assert.equal(VerbaListening.listeningKey({ key, [property]: true }), undefined);
    }
    assert.equal(VerbaListening.listeningKey({ key, target: { closest: () => true } }), undefined);
    assert.equal(VerbaListening.listeningKey({ key, target: { isContentEditable: true } }), undefined);
  }
});

test("synthetic microphone samples drive an input meter only while enabled", async () => {
  let closed = 0;
  global.AudioContext = class {
    state = "running";
    createAnalyser() { return { getFloatTimeDomainData: samples => samples.fill(.25) }; }
    createMediaStreamSource() { return { connect() {} }; }
    async close() { closed++; }
  };
  const meter = { hidden: true };
  const close = VerbaListening.inputMeter({}, meter);
  try {
    await new Promise(resolve => setTimeout(resolve, 120));
    assert.equal(meter.hidden, false);
    assert.equal(meter.value, .75);
  } finally { close(); delete global.AudioContext; }
  assert.equal(closed, 1);
  assert.equal(meter.hidden, true);
  VerbaListening.inputMeter({}, meter)();
  assert.equal(meter.hidden, true);
});

test("LRU bounds measured bytes and entry count; reads refresh, partial content never enters", async () => {
  const store = new Map();
  const scope = "https://example.test/";
  const storage = { async open(name) {
    if (!store.has(name)) store.set(name, new Map());
    const cache = store.get(name);
    const key = path => new URL(path.url || path, scope).href;
    return {
      keys: async () => [...cache.keys()],
      match: async path => cache.get(key(path))?.clone(),
      put: async (path, response) => cache.set(key(path), response),
      delete: async path => cache.delete(key(path)),
    };
  } };
  for (const kind of ["content", "listening"]) {
    const cache = await VerbaCache.open(kind, scope, { count: 2, bytes: 7 }, storage);
    await Promise.all(["a", "b"].map(key => cache.put(key, new Response("123"))));
    await cache.match("a");
    await cache.put("c", new Response("345"));
    assert.equal(await cache.match("b"), undefined);
    assert.equal(await (await cache.match("a")).text(), "123");
    await cache.put("d", new Response("56789", { headers: { "Content-Length": "1" } }));
    assert.deepEqual(await cache.keys(), [scope + "d"]);
    assert.equal(await cache.put("e", new Response("x", { status: 206 })), false);
    await assert.rejects(cache.put("f", new Response("12345678")), { name: "QuotaExceededError" });
    assert.deepEqual(await cache.keys(), [scope + "d"]);
  }
});

test("large bank section grouping and 90 local calendar days exclude out-of-range attempts", () => {
  const sections = Array.from({ length: 50 }, (_, id) => ({ id }));
  const questions = Array.from({ length: 3000 }, (_, i) => ({ uid: String(i), section_id: i % 50 }));
  const grouped = VerbaWorkbenchReading.practiceSections({ sections, questions });
  assert.equal(grouped.length, 50);
  assert.ok(grouped.every((part, i) => part.questions.length === 60 && part.questions[59] === questions[2950 + i]));
  const rows = VerbaStudyTools.activityDays({}, { attempts: [-90, -89, -5, 0, 1].map(day => ({
    submitted_at: new Date(2026, 10, 3 + day, 23, 59, 59).getTime() / 1000, uid: "test:reading1:1", chosen: "A", is_correct: 1,
  })) }, new Date(2026, 10, 3));
  assert.equal(rows.length, 90);
  assert.equal(rows[0].answers, 1);
  assert.equal(rows.at(-1).answers, 1);
  assert.equal(rows.reduce((total, row) => total + row.answers, 0), 3);
});

test("large shared archive converges, preserves values/tombstones and reopens encrypted", async () => {
  const { base, delta, fields, sha256 } = require("../android_native/app/src/test/resources/polish-load.json");
  function verify(wire) {
    const lines = Object.entries(fields).flatMap(([kind, keys]) =>
      (kind === "vocabulary" ? wire.snapshot : wire.web_records)[kind]
        .map(row => [kind, ...keys.split(" ").map(key => row[key] ?? "")].join("|")));
    assert.equal(createHash("sha256").update(lines.sort().join("\n")).digest("hex"), sha256);
  }
  function merge(a, b) {
    return { format: base.format, ...VerbaSync.mergeState(a.snapshot, a.web_records, b) };
  }
  const start = performance.now();
  const merged = merge(base, delta);
  console.log("Web merge ms:", (performance.now() - start).toFixed(1));
  for (const wire of [merged, merge(delta, base), merge(merge(merged, delta), base), merge(merged, base.snapshot)]) verify(wire);
  for (const password of ["", "fixture-only"]) {
    const before = performance.now();
    const saved = await VerbaSync.serializeBackupAsync(merged, password);
    const restored = await VerbaSync.parseBackupAsync(saved, password);
    console.log("Web restore incl export ms, encrypted =", !!password, (performance.now() - before).toFixed(1));
    verify(restored);
  }
});
