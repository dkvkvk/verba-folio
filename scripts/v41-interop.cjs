/* Real Web/Qt protocol round trip; set VERBA_QT_PYTHON to the desktop QA interpreter. */
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { join } = require("node:path");
global.window = globalThis;
for (const name of ["vocab-core", "vocab-study", "sync"]) require("../web/" + name + ".js");
const v = require("./fixtures/v41-mistake-tags.json");
const vector = require("./fixtures/v41-mistake-tags-encrypted.json");
const qtCwd = join(__dirname, "../qt_desktop");
const snippet = String.raw`
import json, sys
import cloud_sync as qt
v = json.load(sys.stdin)
secret = v["passphrase"]
from_web = qt.decrypt_payload(v["from_web"], secret)
canonical = qt.decrypt_payload(v["vector"], secret)
left = {"mistakeTags": v["local"]}
right = {"mistakeTags": v["remote"]}
qt_lr = qt.merge_web_records(left, right)
qt_rl = qt.merge_web_records(right, left)
out = dict(v["legacy"], web_records=qt_lr)
print(json.dumps({"lr":qt_lr.get("mistakeTags"),"rl":qt_rl.get("mistakeTags"),
 "from_web":from_web["web_records"].get("mistakeTags"),"vector":canonical["web_records"].get("mistakeTags"),
 "from_qt":qt.encrypt_payload(out, secret)},ensure_ascii=True))
`;
const comparable = (dict) => Object.fromEntries(Object.entries(dict).map(([key,row]) => [key,{...row,deleted:!!row.deleted}]));
(async () => {
  const expected = comparable(Object.fromEntries(Object.entries(v.winners).map(([key,src])=>[key,v[src][key]])));
  const local = {mistakeTags:v.local};
  const merged = VerbaSync.mergeState(v.legacy.snapshot,local,{...v.legacy,web_records:{mistakeTags:v.remote}},true);
  assert.deepEqual(comparable(merged.web_records.mistakeTags),expected);
  const payload = VerbaSync.buildPayload(merged.snapshot,merged.web_records,"qa");
  const from_web = JSON.parse(await VerbaSync.serializeBackupAsync(payload,v.passphrase));
  const p = spawnSync(process.env.VERBA_QT_PYTHON || "python",["-B","-c",snippet],{
    cwd:qtCwd, env:{...process.env,PYTHONIOENCODING:"utf-8"}, input:JSON.stringify({...v,from_web,vector}),encoding:"utf8",windowsHide:true
  });
  if(p.error) throw p.error;
  if(p.status !== 0) throw new Error(p.stderr || p.stdout || "Qt runner exited " + p.status);
  const qt = JSON.parse(p.stdout.trim().split(/\r?\n/).at(-1));
  for(const key of ["lr","rl","from_web"]) assert.deepEqual(comparable(qt[key]),expected,key);
  assert.deepEqual(comparable(qt.vector),comparable(v.remote));
  const decrypted = await VerbaSync.parseBackupAsync(JSON.stringify(qt.from_qt),v.passphrase);
  assert.deepEqual(comparable(decrypted.web_records.mistakeTags),expected);
  console.log("Verified real Web ↔ Qt AES-GCM decode, shared vector and deterministic LWW in both merge orders.");
})().catch(e=>{console.error(e);process.exitCode=1;});
