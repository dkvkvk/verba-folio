const test = require("node:test");
const assert = require("node:assert/strict");
const { withCloud } = require("./cloud-fixture.cjs");
global.window = globalThis;
for (const name of ["vocab-core", "vocab-study", "sync", "verba-cloud"]) require("../web/" + name);
const cloud = VerbaCloud, sync = VerbaSync, secret = "云端测试-1🌱";
const archive = require("./fixtures/v42-archive.json");
test("Only official sites prefill the server and Pages signs in temporarily", () => {
  const home = new URL("https://red2blue.xyz/");
  const mirror = new URL("https://dkvkvk.github.io/verba-folio/?page=sync");
  assert.equal(cloud.defaultService(home), home.origin);
  assert.equal(cloud.defaultService(mirror), home.origin);
  for (const site of ["https://dkvkvk.github.io/another/", "https://rfid.red2blue.xyz/",
    "https://self.test/verba-folio/", "http://127.0.0.1:8080/"]) {
    assert.equal(cloud.defaultService(new URL(site)), "");
  }
  assert.equal(cloud.temporaryLogin(mirror, home.origin + "/v1/"), true);
  assert.equal(cloud.temporaryLogin(home, home.origin), false);
  assert.equal(cloud.temporaryLogin(mirror, "https://sync.example.org"), false);
});
function sample(term) {
  return sync.buildPayload({ vocabulary: [{ term, meaning: term, updated_at: 2 }] }, {});
}
function memory(doc) {
  return { doc, reads: 0, writes: 0, confirms: 0, backups: [], current: () => true, ready: () => true,
    read() { this.reads++; return this.doc; },
    commit(next) { this.doc = next; this.writes++; },
    confirm(s) { this.confirms++; this.preview = s; return true; },
    backup(wire) { this.backups.push(wire); } };
}
const settle = (api, io, options = {}) => cloud.synchronize(api, secret, io, { repeat: secret, ...options });
async function pair(owner, peer, name = "Qt") {
  const code = await owner.pair();
  await peer.join(code, name);
  const request = (await owner.devices()).pending[0];
  assert.equal(request.name, name);
  await owner.approve(request.id);
  await peer.complete();
  assert.equal(owner.account, peer.account);
}
test("managed accounts sync empty clients, both deletion directions and 304 without any prompt", () =>
  withCloud([], async ({url, invites}) => {
    const a = cloud.connect(url), b = cloud.connect(url);
    await a.signIn("automatic", "synthetic-only", "browser", invites[0]);
    const syncNow = async (api, io) => cloud.synchronize(api, await api.accountSecret(), io, {automatic:true});
    const left = memory(structuredClone(archive));
    assert.equal((await syncNow(a, left)).sent, true);
    await b.signIn("automatic", "synthetic-only", "other");
    const right = memory(sync.buildPayload({vocabulary:[]}, {}));
    assert.equal((await syncNow(b, right)).sent, false);
    const row = right.doc.web_records.highlights[0];
    row.deleted = true;
    row.updated_at += 10;
    assert.equal((await syncNow(b, right)).sent, true);
    assert.equal((await syncNow(a, left)).sent, false);
    assert.equal(left.doc.web_records.highlights[0].deleted, true);
    assert.equal((await syncNow(a, left)).sent, false);
    assert.equal((await a.history()).length, 2);
    assert.equal(left.confirms + right.confirms, 0);
    await assert.rejects(cloud.synchronize(a, await a.accountSecret(), left, {automatic:true,version:1}), /手动/);
  }));
test("strict HTTPS endpoints, empty marker, envelope, response size and credential isolation", async () => {
  for (const url of ["http://example.org", "https://foo@bad.example/", "https://one/a", "https://one/?code=test", "https://one/#abc"])
    assert.throws(() => cloud.endpoint(url));
  assert.equal(cloud.endpoint("http://127.0.0.1:8787"), "http://127.0.0.1:8787/v1");
  assert.equal(cloud.endpoint("https://a.example/v1/"), "https://a.example/v1");
  for (const res of [new Response(null, { status: 204 }), new Response(null, { status: 404 }),
    new Response("<html>ok</html>"), Response.json(archive, { headers: { ETag: '"' + "a".repeat(32) + '"' } }),
    Response.json({ format: "verba-folio-encrypted-1" })]) {
    const api = cloud.connect("https://demo.invalid", async (path, options) => {
      assert.equal(options.redirect, "error");
      assert.equal(options.credentials, "omit");
      assert.equal(options.cache, "no-store");
      if (path.endsWith("pairings")) return Response.json({ device: "a".repeat(32), access: "b".repeat(32),
        refresh: "c".repeat(32), archive: "d".repeat(32), expires_in: 900 });
      assert.equal(options.method, "GET");
      return res;
    });
    await api.join("invite-test", "test");
    await assert.rejects(settle(api, memory(archive)));
  }
  assert.throws(() => cloud.validate({ ...archive, version: "99.0.0" }), /升级/);
  assert.throws(() => cloud.validate({ ...archive, web_records: { future: [] } }), /升级/);
});
test("independent clients, stale preview, failed persistence, 304, simultaneous 412, lost response and replay", () =>
  withCloud([], async ({url, invites}) => {
    let dropped = false, offline = false, writes = 0, notModified = 0, conflicts = 0;
    const transport = async (uri, options) => {
      if (offline) throw new TypeError("offline");
      assert.ok(!(options.body || "").includes(secret));
      const result = await fetch(uri, options);
      if (result.status === 304) notModified++;
      if (result.status === 412) conflicts++;
      if (options.method === "PUT") {
        writes++;
        assert.equal(JSON.parse(options.body).format, sync.ENCRYPTED_FORMAT);
        if (dropped) { dropped = false; await result.text(); throw new TypeError("reply lost"); }
      }
      return result;
    };
    const a = cloud.connect(url, transport), b = cloud.connect(url, transport);
    await a.join(invites[0], "Web");
    const left = memory(sample("left")), right = memory(sample("right"));
    await assert.rejects(settle(a, left, {repeat: "bad"}));
    await settle(a, left);
    await pair(a, b);
    await assert.rejects(cloud.synchronize(b, "wrong", right), /口令/);
    assert.equal(right.writes, 0);
    const first = right.doc;
    const confirm = right.confirm;
    right.confirm = () => false;
    assert.equal(await settle(b, right), null);
    assert.equal(right.doc, first);
    right.confirm = confirm;
    const commit = right.commit;
    right.commit = () => { throw Error("disk full"); };
    await assert.rejects(settle(b, right), /disk full/);
    assert.equal(writes, 1);
    right.commit = commit;
    right.confirms = 0;
    right.confirm = () => {
      right.confirms++;
      if (right.confirms === 1) right.doc = cloud.merged(first, sample("during-preview"));
      return true;
    };
    await settle(b, right);
    assert.equal(right.confirms, 2);
    assert.equal(right.doc.snapshot.vocabulary.length, 3);
    await settle(a, left, { automatic: true });
    assert.equal(cloud.business(left.doc), cloud.business(right.doc));
    const oldWrites = writes;
    await settle(b, right, { automatic: true });
    assert.equal(writes, oldWrites);
    assert.ok(notModified);
    offline = true;
    left.doc = cloud.merged(left.doc, sample("offline"));
    await assert.rejects(settle(a, left, { automatic: true }), e => e.code === 0);
    offline = false;
    dropped = true;
    await assert.rejects(settle(a, left, { automatic: true }), e => e.code === 0);
    const beforeRetry = writes;
    await settle(a, left, { automatic: true });
    assert.equal(writes, beforeRetry);
    await settle(b, right, { automatic: true });
    left.doc = cloud.merged(left.doc, sample("one"));
    right.doc = cloud.merged(right.doc, sample("two"));
    const original = [a.push, b.push];
    let release;
    const both = new Promise(r => { release = r; });
    let n = 0;
    for (const [i, api] of [a,b].entries()) api.push = async (...args) => {
      if (++n === 2) release();
      await both;
      return original[i](...args);
    };
    await Promise.all([settle(a, left, { automatic: true }), settle(b, right, { automatic: true })]);
    assert.equal(conflicts, 1);
    await settle(a, left);
    await settle(b, right);
    assert.equal(cloud.business(left.doc), cloud.business(right.doc));
    assert.equal(right.doc.snapshot.vocabulary.length, 6);
    assert.equal((await a.history()).length, 5);
    await a.revoke(b.device);
    await assert.rejects(a.revoke(b.device), e => e.unknownDevice);
    await assert.rejects(settle(b, right), e => e.revoked);
  }));

test("selective history recovery supersedes tombstones without rolling back another record", () =>
  withCloud([], async ({url, invites}) => {
    const a = cloud.connect(url), b = cloud.connect(url);
    await a.join(invites[0], "1");
    await pair(a, b, "Android");
    const left = memory(structuredClone(archive));
    await settle(a, left);
    const right = memory(structuredClone(archive));
    const mark = right.doc.web_records.highlights[0];
    mark.deleted = true; mark.updated_at += 4;
    right.doc.web_records.notes[0].note = "new note";
    right.doc.web_records.notes[0].updated_at += 4;
    await assert.rejects(settle(b, right, {automatic:true}), /删除/);
    assert.equal((await a.history()).length, 1);
    await settle(b, right);
    assert.equal(right.preview.remoteDeleted, 1);
    await assert.rejects(settle(a, left, {automatic:true}), /删除/);
    await settle(a, left);
    assert.equal(left.doc.web_records.highlights[0].deleted, true);
    left.choose = options => options.find(r => r.field === "highlights");
    await settle(a, left, {version:1});
    assert.equal(left.backups.length, 1);
    assert.equal((await sync.parseBackupAsync(left.backups[0], secret)).web_records.highlights[0].deleted, true);
    await settle(b, right);
    assert.equal(right.doc.web_records.highlights[0].deleted, false);
    assert.equal(right.doc.web_records.notes[0].note, "new note");
    assert.equal((await a.history()).length, 3);
  }));

test("recovery racing a second writer preserves both edits and only backs up once", () =>
  withCloud([], async ({url, invites}) => {
    let stale = 0;
    const web = cloud.connect(url, async (...args) => {
      const response = await fetch(...args);
      if (response.status === 412) stale++;
      return response;
    });
    const phone = cloud.connect(url);
    await web.join(invites[0], "Web");
    await pair(web, phone, "Phone");
    const left = memory(sample("first"));
    left.doc.web_records.notes = [
      {uid:"n1", note:"A1", updated_at:1}, {uid:"n2", note:"B1", updated_at:1}];
    await settle(web, left);
    Object.assign(left.doc.web_records.notes.find(row => row.uid === "n1"), {note:"A2", updated_at:2});
    await settle(web, left);
    const right = memory(structuredClone(left.doc));
    Object.assign(right.doc.web_records.notes.find(row => row.uid === "n2"), {note:"B2", updated_at:3});
    left.choose = choices => choices.find(item => item.field === "notes" && item.key === "n1");
    const put = web.push;
    web.push = async (...args) => {
      web.push = put;
      assert.equal((await settle(phone, right, {automatic:true})).sent, true);
      return put(...args);
    };
    assert.equal((await settle(web, left, {version:1})).clean, true);
    assert.equal(stale, 1);
    assert.equal(left.backups.length, 1);
    function notes(doc) { return Object.fromEntries(doc.web_records.notes.map(row => [row.uid, row.note])); }
    assert.deepEqual(notes(await sync.parseBackupAsync(left.backups[0], secret)), {n1:"A2", n2:"B1"});
    assert.deepEqual(notes((await web.pull(secret, 3)).payload), {n1:"A2", n2:"B2"});
    assert.deepEqual(notes((await phone.pull(secret)).payload), {n1:"A1", n2:"B2"});
    assert.equal((await settle(phone, right)).sent, false);
    assert.equal(cloud.business(left.doc), cloud.business(right.doc));
    assert.equal((await web.history()).length, 4);
  }));

test("equal timestamps converge on deletion regardless of the device that synced first", () => {
  const left = sample("first"), right = sample("first");
  left.web_records.notes = [{uid:"shared", note:"edited", updated_at:1005, deleted:false}];
  right.web_records.notes = [{uid:"shared", note:"", updated_at:1005, deleted:true}];
  const a = cloud.merged(left, right), b = cloud.merged(right, left);
  assert.equal(a.web_records.notes[0].deleted, true);
  assert.equal(cloud.business(a), cloud.business(b));
  assert.equal(cloud.business(cloud.merged(left, b)), cloud.business(a));
  assert.equal(cloud.business(cloud.merged(right, a)), cloud.business(b));
});

test("legacy rows without deleted can be restored over a newer tombstone", () => {
  assert.throws(() => cloud.validate({...archive, web_records: {vocabulary: []}}));
  assert.throws(() => cloud.validate({...archive, version: "4..0"}));
  for (const field of ["notes", "bookmarks"]) {
    const latest = structuredClone(archive);
    const record = latest.web_records[field][0];
    record.deleted = true;
    record.updated_at++;
    const option = cloud.recoverable(archive, latest).find(item => item.field === field);
    const restored = cloud.recover(latest, option).web_records[field][0];
    assert.equal(restored.deleted, false);
    assert.ok(restored.updated_at > record.updated_at);
  }
});

test("preflight ciphertext, focus change, failed save and idempotent retry only after sending", async () => {
  const tag = '"' + "a".repeat(32) + '"';
  let wire = await sync.encryptPayload(sample("other"), secret);
  const puts = [], prepared = [];
  const api = cloud.connect("https://demo.invalid", async (uri, options) => {
    if (uri.endsWith("pairings")) return Response.json({ device: "a".repeat(32), access: "b".repeat(32),
      refresh: "c".repeat(32), archive: "d".repeat(32), expires_in: 900 });
    if (options.method === "GET") return Response.json(wire, { headers: { ETag: tag } });
    puts.push({ key: options.headers["Idempotency-Key"], body: options.body });
    throw new TypeError("lost reply");
  });
  await api.join("invite-test", "test");
  const tooBig = memory(sample("large"));
  tooBig.doc.web_records.notes = [{ uid: "large", note: "a".repeat(7 * 1024 * 1024), updated_at: 4 }];
  await assert.rejects(settle(api, tooBig), /9 MiB/);
  assert.equal(tooBig.writes, 0);
  const io = memory(sample("local")), prepare = api.prepare;
  api.prepare = async (...args) => {
    const result = await prepare(...args);
    prepared.push(result);
    if (prepared.length === 1) io.ready = () => false;
    return result;
  };
  await assert.rejects(settle(api, io, { automatic: true }), /正在编辑/);
  assert.equal(io.writes, 0);
  io.ready = () => true;
  const commit = io.commit;
  io.commit = () => { throw Error("quota"); };
  await assert.rejects(settle(api, io), /quota/);
  assert.equal(puts.length, 0);
  io.commit = commit;
  for (let i = 0; i < 2; i++) await assert.rejects(settle(api, io), e => e.code === 0);
  assert.equal(new Set(prepared.slice(0, 3).map(p => p.key)).size, 3);
  assert.equal(puts.length, 2);
  assert.deepEqual(puts[0], puts[1]);
  wire = JSON.parse(puts[1].body);
  assert.equal((await settle(api, io)).sent, false);
  assert.notEqual((await api.prepare(io.doc, secret, tag)).key, puts[1].key);
});
