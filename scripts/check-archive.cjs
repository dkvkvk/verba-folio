const test = require("node:test");
const assert = require("node:assert/strict");
global.window = globalThis;
for (const name of ["vocab-core", "vocab-study", "sync"]) require("../web/" + name + ".js");
const sync = VerbaSync;
const archive = require("./fixtures/v42-archive.json");
const { legacy } = require("./fixtures/v41-mistake-tags.json");
const uid = archive.web_records.attempts[0].uid;
const overview = payload => sync.archiveOverview(payload.snapshot, payload.web_records, 22);

test("equal-time notes, studio metadata, attempts and legacy bookmarks converge in either order", () => {
  const left = structuredClone(archive), right = structuredClone(archive);
  for (const [index, client] of [left, right].entries()) {
    const records = client.web_records;
    records.bookmarks = [{paper_key:"p", q_no:index + 1, updated_at:12}];
    records.notes[0].note = ["甲","乙"][index];
    records.attempts.push({uid:"other",chosen:["B","C"][index],is_correct:1,submitted_at:12});
  }
  right.web_records.compositions[0].reflection = "Review the topic.";
  right.web_records.attempts[0].round_finished = true;
  const merge = (a,b) => sync.mergeState(a.snapshot,a.web_records,b);
  const both = merge(left,right);
  assert.deepEqual(both,merge(right,left));
  assert.deepEqual(both,merge(both,left));
  assert.equal(both.web_records.compositions[0].reflection, "Review the topic.");
  assert.equal(both.web_records.notes[0].note, "甲");
  assert.deepEqual(both.web_records.bookmarks.map(r=>r.q_no),[1,2]);
  assert.equal(both.web_records.attempts.length,3);
  assert.equal(both.web_records.attempts[0].round_finished,true);
});

test("a native text mark retains its UUID across legacy renumbering, repeated text and reversal", () => {
  const mark = {id:"3b59b97a-48f0-4388-a6e4-3afc56cac450",paper_key:"paper",section:"reading1",passage_index:0,
    start_offset:1,end_offset:5,text:"work",created_at:"2026-01-01T00:00:00"};
  const file = marks => ({...legacy.snapshot,study:{format:"cet6-backup",version:1,sessions:[],wrong_book:[],
    favorites:[],notes:[],manual_fixes:[],text_marks:marks}});
  const a = file([mark]);
  const b = file([{...mark,id:3},{...mark,id:"3b59b97a-48f0-4388-a6e4-3afc56cac451",start_offset:6,end_offset:10}]);
  const plan = sync.previewBackup(a,{},b);
  assert.equal(plan.incoming.highlights.added,1);
  assert.deepEqual(plan.merged,sync.mergeState(b,{},a));
  assert.deepEqual(plan.merged.snapshot.study.text_marks,[mark,b.study.text_marks[1]]);
});

test("health overview counts live records, native marks and each pending question once", () => {
  const copy = structuredClone(archive);
  const web = copy.web_records;
  web.compositions.push({ ...web.compositions[0], uid: "empty", draft: "  " });
  web.attempts.push({ uid: "unanswered", chosen: "", is_correct: 0, submitted_at: 9 });
  web.highlights.push({ ...web.highlights[0], id: "deleted", deleted: true });
  copy.snapshot.study = { format:"cet6-backup", version:1, favorites:[], sessions:[], notes:[], manual_fixes:[],
    text_marks:[{uid:"native-mark", paper_key:"paper", text:"quotation", id:3, created_at:"2024-03-08 09:00:00"}],
    wrong_book:[{uid, last_wrong_at:"2024-03-08 09:00:00", wrong_count:2, resolved:0}] };
  const {bytes, ...stats} = overview(copy);
  assert.deepEqual(stats, {vocabulary:1,wrong:1,mistakeTags:1,compositions:1,examSims:1,videoLinks:1,highlights:2,lastSyncAt:22});
  assert.ok(bytes > JSON.stringify(copy.snapshot).length);
  web.mastery[0] = {uid, resolved:true, updated_at:1800000000};
  assert.equal(overview(copy).wrong, 0);
  web.attempts.push({uid:"exam", sim_id:"sim1", chosen:"", is_correct:0});
  assert.equal(overview(copy).wrong, 1);
  const preview = sync.previewBackup(legacy.snapshot, legacy.web_records, copy);
  assert.equal(preview.incoming.highlights.added, 2);
});

test("both backup envelopes yield the same non-mutating merge preview and ignore older rows", async () => {
  const before = structuredClone(archive);
  const local = structuredClone(archive);
  local.snapshot.vocabulary[0].updated_at = 24;
  local.snapshot.vocabulary[0].meaning = "本机释义";
  local.web_records.mastery[0] = {uid, resolved:true, updated_at:4};
  const unchanged = structuredClone(local);
  for (const password of ["", "round-preview-口令"]) {
    const wire = await sync.serializeBackupAsync(archive, password);
    if (password) await assert.rejects(sync.parseBackupAsync(wire, "different"));
    const decoded = await sync.parseBackupAsync(wire, password);
    const first = sync.previewBackup(legacy.snapshot, legacy.web_records, decoded);
    for (const name of ["vocabulary", "wrong", "mistakeTags", "compositions", "examSims", "videoLinks", "highlights"]) {
      assert.deepEqual(first.incoming[name], { added:1, updated:0 }, name);
    }
    const plan = sync.previewBackup(local.snapshot, local.web_records, decoded);
    assert.deepEqual(plan.merged, sync.mergeState(local.snapshot, local.web_records, decoded));
    for (const [field, delta] of Object.entries(plan.incoming)) {
      assert.equal(delta.added + delta.updated, 0, field);
    }
    assert.equal(plan.merged.snapshot.vocabulary[0].meaning, "本机释义");
  }
  assert.deepEqual(archive, before);
  assert.deepEqual(local, unchanged);
});

test("updates, mastery, tombstones and old Qt JSON are projected without phantom new items", () => {
  const patch = structuredClone(archive);
  patch.web_records.mastery[0] = {uid, resolved:true, updated_at:9};
  patch.web_records.mistakeTags[uid] = {uid, tags:[], deleted:true, note:"", updated_at:5000};
  Object.assign(patch.web_records.highlights[0], {deleted:true, updated_at:11});
  patch.web_records.videoLinks[0] = {key:"q:"+uid, deleted:true, updated_at:8};
  Object.assign(patch.web_records.compositions[0], {draft:"Revision.",updated_at:44});
  Object.assign(patch.web_records.examSims[0], {objective:210,updated_at:43});
  const { deleted, incoming, merged } = sync.previewBackup(archive.snapshot, archive.web_records, patch);
  assert.deepEqual(deleted, { videoLinks:1, highlights:1, mistakeTags:1 });
  for (const key of ["wrong","compositions","examSims","videoLinks","mistakeTags","highlights"]) {
    assert.deepEqual(incoming[key], {added:0,updated:1}, key);
  }
  assert.equal(overview(merged).wrong, 0);
  assert.equal(overview(merged).highlights, 0);
  const qt = sync.parseBackup(JSON.stringify({...legacy.snapshot,format:"cet-practice-qt-backup"}));
  assert.equal(sync.previewBackup(archive.snapshot, archive.web_records, qt).incoming.vocabulary.updated, 0);
  assert.throws(() => sync.parseBackup(JSON.stringify({...archive, web_records:{highlights:[{id:"bad"}]}})));
  assert.throws(() => sync.parseBackup(JSON.stringify({...archive, snapshot:{...archive.snapshot,vocabulary:[null]}})));
});
