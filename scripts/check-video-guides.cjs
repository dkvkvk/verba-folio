// All BV codes are artificial test fixtures, never curated recommendations.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
global.window = globalThis;
for (const file of ["vocab-core", "vocab-study", "sync"]) require("../web/" + file + ".js");
const v = VerbaVideo, sync = VerbaSync;
const fixture = require("../android_native/app/src/test/resources/video-guides-fixture.json");
const paper = { paper_key: "test-paper", title: "2026 年 6 月六级 · 第 2 套 & A", exam: "cet6" };
const q = { uid: "test-paper:reading1:1", section_id: "reading1", section_title: "阅读", q_no: 1 };
const id = "BV0000000009", url = "https://www.bilibili.com/video/" + id;
const live = { key: "q:" + q.uid, updated_at: 10, deleted: false, bvid: id, p: 1, t: 0 };
test("exact BV / official HTTPS hosts, bounded part and start, short links never expanded", () => {
  assert.deepEqual(v.parse(id), { bvid: id, p: 1, t: 0 });
  assert.deepEqual(v.parse(url + "/?p=2&t=1h2m3s&from=foo#test"), { bvid: id, p: 2, t: 3723 });
  assert.deepEqual(v.parse(url.replace("www.", "m.") + "?t=71"), { bvid: id, p: 1, t: 71 });
  assert.throws(() => v.parse("https://b23.tv/test"), /完整链接/);
  for (const bad of [id.toLowerCase(), id + "a", "javascript:alert(1)", "data:abc", "//www.bilibili.com/video/" + id,
    url.replace("https", "http"), url.replace("www.", "user@www."), url.replace(".com", ".com.example.org"),
    url.replace(".com", ".com:443"), url.replace("video", "foo/../video"), url + "/x",
    ...["p=0", "p=1001", "p=1&p=3", "p=", "t=", "t=1.5", "t=-1", "t=86401", "t=1s2m", "t=1&t=2"].map(x => url + "?" + x)]) {
    assert.throws(() => v.parse(bad), undefined, bad);
  }
});
test("user q,s,p beat every index entry; every bundled paper has an encoded official search fallback", () => {
  const rows = v.scopes(paper, q).map(([key], i) => ({ ...live, key, p: i + 1 }));
  for (let i = 0; i < 3; i++) {
    assert.equal(v.resolve(paper, q, rows.slice(i), fixture).clip.p, i + 1);
    const question = [{ ...q }, { ...q, uid: "other" }, null][i];
    assert.equal(v.resolve(paper, question, [], fixture).clip.bvid, "BV000000000" + (3 - i));
  }
  assert.equal(v.resolve(paper, q, [], { version: 1, items: { "test-paper": { paper: { bvid: "bad" } } } }), null);
  const index = require("../web/video-guides.json");
  assert.equal(index.version, 1);
  const catalog = new Map(require("../web/writing-tasks.json").map(row => [row.paper_key, row]));
  assert.ok(catalog.size >= 168);
  for (const p of catalog.values()) {
    assert.equal(v.resolve(p, q, [], { version: 1, items: {} }), null);
    const target = new URL(v.search(p, q));
    assert.equal(target.origin + target.pathname, "https://search.bilibili.com/all");
    const words = target.searchParams.get("keyword");
    assert.ok(words.includes(p.title) && words.includes("真题讲解") && words.includes("第1题"));
  }
  assert.match(v.search(paper, q), /%26/);
});
test("old backups, plaintext, encrypted envelopes, durable deletions and UTF-16 LWW ties", async () => {
  const payload = sync.buildPayload({ study: null, vocabulary: [] },
    { videoLinks: [{ ...live, raw: url, token: "drop" }], notes: [{ uid: "note", note: "笔记" }] });
  assert.deepEqual(payload.web_records.videoLinks, [live]);
  assert.deepEqual(sync.diffSyncPreview({}, {}, payload).incoming.videoLinks, { added: 1, updated: 0 });
  const prior = sync.parseBackup(JSON.stringify({ ...payload, web_records: { notes: payload.web_records.notes } }));
  for (const pass of ["", "测试口令"]) {
    const wire = await sync.serializeBackupAsync(payload, pass);
    const decoded = await sync.parseBackupAsync(wire, pass);
    assert.deepEqual(sync.mergeState(prior.snapshot, prior.web_records, decoded).web_records.videoLinks, [live]);
    assert.deepEqual(sync.mergeState(payload.snapshot, payload.web_records, prior).web_records, payload.web_records);
  }
  const tombstone = { key: live.key, updated_at: 10, deleted: true };
  const low = { ...live, title: "😀" }, high = { ...live, title: "\uE000" };
  for (const [a, b] of [[low, high], [high, low]]) {
    assert.deepEqual(v.merge([a, b]), [high]);
    assert.deepEqual(v.merge([a, tombstone, b]), [tombstone]);
  }
  assert.equal(v.resolve(paper, q, [tombstone], fixture).clip.bvid, "BV0000000003");
  assert.throws(() => sync.parseBackup(JSON.stringify({ ...payload, web_records: { videoLinks: [{ ...live, p: -1 }] } })), /videoLinks/);
  for (const name of ["sync-vector", "video-sync-vector"]) {
    const vector = JSON.parse(fs.readFileSync(path.join(__dirname, "../android_native/app/src/test/resources", name + ".json")));
    const wire = await sync.decryptPayload(vector.envelope, vector.passphrase);
    assert.deepEqual(wire, vector.payload);
    if (name === "video-sync-vector") {
      assert.deepEqual(sync.mergeState({}, {}, wire).web_records.videoLinks, wire.web_records.videoLinks);
    }
  }
});
