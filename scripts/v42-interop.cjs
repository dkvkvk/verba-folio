// Run with JDK/Android SDK and Qt requirements installed. No server or user profile.
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
global.window = globalThis;
for (const name of ["vocab-core", "vocab-study", "sync"]) require("../web/" + name + ".js");
const sync = VerbaSync;
const fixture = require("./fixtures/v41-mistake-tags.json");
const archive = require("./fixtures/v42-archive.json");
const exam = require("../android_native/app/src/test/resources/exam-sync-vector.json").payload;
const { passphrase, legacy } = fixture;
const paper_key = "cet4-2025-12-1", uid = paper_key + ":reading:1";
const mark = {id:"3b59b97a-48f0-4388-a6e4-3afc56cac450",paper_key,section:"reading1",
  passage_index:0,start_offset:3,end_offset:7,text:"work",created_at:"2026-01-01T00:00:00"};
function client(newer) {
  const updated_at = newer ? 42 : 38;
  const word = {term:"work", meaning:newer ? "奏效" : "工作", tags:["阅读"], stage:1, due:100, reviewed_at:2, updated_at};
  const sim = {...exam.web_records.examSims[0], answers:{ [uid]:newer ? "B" : "A" }};
  const study = {format:"cet6-backup",version:1,sessions:[],wrong_book:[],favorites:[],notes:[],
    manual_fixes:[],text_marks:[mark]};
  return {format:legacy.format, snapshot:{...legacy.snapshot, study, vocabulary:[word]}, web_records:{
    examSims:[sim], mistakeTags: newer ? fixture.remote : fixture.local,
    mastery:[{uid, resolved:newer, updated_at:42}],
    videoLinks:[{key:"q:"+uid, updated_at, deleted:newer, ...(!newer && {bvid:"BV1234567890",p:1,t:0})}],
    bookmarks:[{paper_key, q_no:newer ? 2 : 1, updated_at:4}],
    notes:[{uid, note:newer ? "新笔记" : "旧笔记", updated_at},
      {uid:"tie",note:newer ? "乙" : "甲",updated_at:80}],
    attempts:[{uid, chosen:"A", is_correct:0, submitted_at:3.5, ...(newer && {round_finished:true})},
      {uid:"other",chosen:newer ? "C" : "D", is_correct:1, submitted_at:9}],
    highlights:[{paper_key,id:"quote",target:"passage",start:1,end:5,text:"work",color:"yellow",note:"摘抄",updated_at:42,deleted:newer}],
    compositions:[{paper_key,uid:"draft",type:"writing",draft:newer ? "Revision." : "Draft.",ai_feedback:"",
      rubric_checks:[1],updated_at, ...(!newer && {completed_at:29})},
      {paper_key,uid:"draft-tie",type:"writing",draft:"Same.",ai_feedback:"",rubric_checks:[],
        updated_at:10, ...(newer && {reflection:"Check the topic."})}],
  }};
}
const left = client(false), right = client(true);
function merge(a,b) {
  return {format:legacy.format,...sync.mergeState(a.snapshot,a.web_records,b)};
}
const qtProgram = String.raw`
import sys,json,tempfile
from pathlib import Path
import cloud_sync as qt
from archive_health import overview, import_changes
from lan import incoming_marks
from vocabulary import WordBook
data = json.load(sys.stdin)
def merge(a,b):
    book = WordBook.__new__(WordBook)
    book.items = {}
    for payload in (a,b):
        book.merge(qt.normalize_snapshot(payload["snapshot"])["vocabulary"], save=False, synchronize=True)
    study = a["snapshot"]["study"]
    marks = study["text_marks"]
    study = dict(study, text_marks=marks + incoming_marks(marks, b["snapshot"]["study"]["text_marks"]))
    return dict(format=a["format"], snapshot=dict(a["snapshot"], study=study, vocabulary=list(book.items.values())),
                web_records=qt.merge_web_records(a["web_records"], b["web_records"]))
left,right,secret = data["left"],data["right"],data["passphrase"]
lr,rl = merge(left,right),merge(right,left)
result = dict(lr=lr,rl=rl,encrypted=qt.encrypt_payload(lr,secret))
with tempfile.TemporaryDirectory() as folder:
    path = Path(folder) / "local.json"
    def read(document):
        path.write_text(json.dumps(document), encoding="utf-8")
        return qt.read_local_backup(path,secret)
    for name in ("web","android","plain","androidPlain"):
        if name in data:
            assert read(data[name]) == read(lr), name
            result[name]=qt.decrypt_payload(data[name],secret)
    archive = read(data["archive"])
    stats = overview(archive)
    changes = import_changes(read(data["legacy"]), archive)
    for key in data["keys"]:
        assert stats[key] == changes[key]["added"] == 1 and changes[key]["updated"] == 0, (key, stats, changes)
    for key in data["details"]:
        assert changes[key]["added"] == 1 and changes[key]["updated"] == 0, (key, changes)
print(json.dumps(result))
`;
function qt(data) {
  const p = spawnSync(process.env.VERBA_QT_PYTHON || "python",["-B","-c",qtProgram],{
    cwd:join(__dirname,"../qt_desktop"), windowsHide:true, encoding:"utf8",
    input:JSON.stringify(data), env:{...process.env,PYTHONIOENCODING:"utf-8"},
  });
  if (p.status !== 0) throw p.error || Error(p.stderr);
  return JSON.parse(p.stdout.trim().split(/\r?\n/).at(-1));
}

async function main() {
  const expected = merge(left,right);
  assert.deepEqual(expected, merge(right,left));
  assert.deepEqual(expected, merge(expected,left));
  assert.deepEqual(expected, merge(right,expected));
  assert.deepEqual(expected, merge(expected,legacy));
  assert.deepEqual(expected.snapshot.study.text_marks,[mark]);
  assert.equal(expected.web_records.examSims[0].answers[uid],"B");
  assert.equal(expected.web_records.compositions[0].completed_at,29);
  assert.equal(expected.web_records.compositions[0].draft,"Revision.");
  assert.equal(expected.web_records.compositions[1].reflection,"Check the topic.");
  assert.equal(expected.web_records.notes.find(r => r.uid === "tie").note,"甲");
  assert.equal(expected.web_records.bookmarks.length, 2);
  assert.equal(expected.web_records.attempts.find(r => r.uid === uid).round_finished, true);
  assert.equal(expected.web_records.mistakeTags["paper::equal-delete"].deleted,true);
  const web = JSON.parse(await sync.serializeBackupAsync(expected,passphrase));
  const keys = ["vocabulary","wrong","mistakeTags","compositions","examSims","videoLinks","highlights"];
  const stats = sync.archiveOverview(archive.snapshot, archive.web_records);
  const { incoming } = sync.previewBackup(legacy.snapshot, legacy.web_records, archive);
  for (const key of keys) {
    assert.equal(stats[key], 1, key);
    assert.deepEqual(incoming[key], {added:1,updated:0}, key);
  }
  const details = ["attempts","notes","bookmarks","mastery"];
  for (const key of details) assert.deepEqual(incoming[key], {added:1, updated:0}, key);
  const data = {left,right,passphrase,web,plain:expected,archive,legacy,keys,details};
  const desktop = qt(data);
  const verify = async (result, client) => {
    for (const [key,value] of Object.entries(result)) {
      assert.deepEqual(await sync.parseBackupAsync(JSON.stringify(value),passphrase),expected,client+" "+key);
    }
  };
  await verify(desktop,"Qt");
  console.log("Web ↔ Qt passed. Checking Android JVM…");
  const dir = fs.mkdtempSync(join(tmpdir(),"verba-interop-"));
  try {
    fs.writeFileSync(join(dir,"clients.json"), JSON.stringify({...data,qt:desktop.encrypted,qtPlain:desktop.lr}));
    const windows = process.platform === "win32";
    const args = [":app:testDebugUnitTest","--tests","*ArchiveInteropTest","--rerun","--console=plain"];
    if (process.env.VERBA_GRADLE_OFFLINE === "1") args.push("--offline");
    const p = spawnSync(windows ? "cmd.exe" : "./gradlew",windows ? ["/d","/c","gradlew.bat",...args] : args,{
      cwd:join(__dirname,"../android_native"), windowsHide:true, stdio:"inherit",
      env:{...process.env,VERBA_INTEROP_DIR:dir},
    });
    if (p.status !== 0) throw p.error || Error("Android interop test failed");
    const mobile = JSON.parse(fs.readFileSync(join(dir,"android.json"),"utf8"));
    await verify(mobile,"Android");
    await verify(qt({...data,android:mobile.encrypted,androidPlain:mobile.lr}),"Qt ← Android");
    console.log("Web, Qt and Android passed local preview counts, plain and encrypted round trips and both LWW merge orders.");
  } finally {
    for (const name of ["clients.json","android.json"]) fs.rmSync(join(dir,name),{force:true});
    fs.rmdirSync(dir);
  }
}
main().catch(error=>{ console.error(error); process.exitCode=1; });
