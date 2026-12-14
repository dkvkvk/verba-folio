const test = require("node:test"), assert = require("node:assert/strict");
global.window = globalThis;
for (const name of ["vocab-core", "vocab-study", "sync"]) require("../web/" + name + ".js");
const v = require("./fixtures/v41-mistake-tags.json");
const snap = v.legacy.snapshot;
const wire = (tags) => ({ ...v.legacy, web_records: { ...v.legacy.web_records, mistakeTags: tags } });
const expected = Object.fromEntries(Object.entries(v.winners).map(([id, source]) => [id, v[source][id]]));
function canonical(dict) {
  return Object.fromEntries(Object.entries(dict).map(([key,row]) => [key,{ ...row, deleted: !!row.deleted }]));
}
test("v4.1 optional mistake tags keep old backups and converge in both replica directions", () => {
  const old = VerbaSync.parseBackup(JSON.stringify(v.legacy));
  assert.equal(Object.hasOwn(old.web_records, "mistakeTags"), false);
  assert.equal(Object.hasOwn(VerbaSync.buildPayload(snap, old.web_records).web_records, "mistakeTags"), false);
  for (const [left,right] of [[v.local,v.remote],[v.remote,v.local]]) {
    const next = VerbaSync.mergeState(snap,{mistakeTags:left},wire(right),true);
    assert.deepEqual(canonical(next.web_records.mistakeTags),canonical(expected));
    const idempotent = VerbaSync.mergeState(next.snapshot,next.web_records,wire(right),true);
    assert.deepEqual(canonical(idempotent.web_records.mistakeTags),canonical(expected));
    const oldPeer = VerbaSync.mergeState(next.snapshot,next.web_records,old,true);
    assert.deepEqual(canonical(oldPeer.web_records.mistakeTags),canonical(expected));
  }
});
test("v4.1 mistake tags round-trip the same authenticated AES-GCM envelope", async () => {
  const payload = VerbaSync.buildPayload(snap,{mistakeTags:expected},"qa");
  const json = await VerbaSync.serializeBackupAsync(payload,v.passphrase);
  const envelope = JSON.parse(json);
  assert.equal(envelope.format,"verba-folio-encrypted-1");
  assert.equal(envelope.cipher,"AES-256-GCM");
  assert.equal(json.includes("paper::equal-delete"),false);
  assert.equal(json.includes("重新定位"),false);
  const back = await VerbaSync.parseBackupAsync(json,v.passphrase);
  assert.equal(back.format,"verba-folio-sync-1");
  assert.deepEqual(canonical(back.web_records.mistakeTags),canonical(expected));
  await assert.rejects(VerbaSync.parseBackupAsync(json,v.passphrase+"-wrong"));
});

test("v4.1 native-compatible canonical encryption vector authenticates and preserves UTF-8 notes", async () => {
  const fixture = require("./fixtures/v41-mistake-tags-encrypted.json");
  const result = await VerbaSync.parseBackupAsync(JSON.stringify(fixture), v.passphrase);
  assert.deepEqual(canonical(result.web_records.mistakeTags), canonical(v.remote));
});
