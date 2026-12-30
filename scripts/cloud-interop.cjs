// Real loopback API, three independent logins. All credentials below are synthetic and single-run.
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { withCloud } = require("./cloud-fixture.cjs");
global.window = globalThis;
for (const name of ["vocab-core", "vocab-study", "sync", "verba-cloud"]) require("../web/" + name);
const sample = require("./fixtures/v42-archive.json");

const qtProgram = String.raw`
import json, re, sys
from cloud_sync import LAN_FORMAT, SYNC_FORMAT, decrypt_payload, encrypt_payload
from verba_cloud import VerbaClient, synchronize
from verba_merge import validate, business
cfg = json.load(sys.stdin)
assert re.fullmatch("http://127[.]0[.]0[.]1:[0-9]+", cfg["url"])
api = VerbaClient(cfg["url"])
api.account(cfg["username"], cfg["password"], "Qt")
secret = cfg.get("secret", "")
backup_key = api.account_secret() if api.mode == "account" else secret
local = [validate(dict(format=SYNC_FORMAT, snapshot=dict(format=LAN_FORMAT, study=None,
            vocabulary=[dict(term="desktop", meaning="桌面", updated_at=2)]),
            web_records=dict(notes=[dict(uid="shared", note="", updated_at=2, deleted=True)])))]
def commit(before, result):
    assert before == business(local[0])
    local[0] = result
    return True
result = synchronize(api, secret, read=lambda:local[0], commit=commit, confirm=lambda _:True)
assert result["clean"]
assert result["sent"] == ("mobile" not in cfg), "Unexpected Qt upload"
if "mobile" in cfg:
    assert business(local[0]) == business(decrypt_payload(cfg["mobile"], backup_key))
assert not synchronize(api, secret, read=lambda:local[0], commit=commit, confirm=lambda _:True)["sent"]
print(json.dumps(encrypt_payload(local[0], backup_key)))
api.logout()
`;

function qt(config) {
  const p = spawnSync(process.env.VERBA_QT_PYTHON || "python", ["-B", "-c", qtProgram], {
    cwd: join(__dirname, "../qt_desktop"), input: JSON.stringify(config), encoding: "utf8",
    windowsHide: true, env: { ...process.env, PYTHONUTF8: "1" }, timeout: 90000,
  });
  if (p.status !== 0) throw p.error || Error(p.stderr);
  return JSON.parse(p.stdout);
}
function android(config) {
  const dir = fs.mkdtempSync(join(tmpdir(), "verba-cloud-test-"));
  try {
    fs.writeFileSync(join(dir, "input.json"), JSON.stringify(config), { mode: 0o600 });
    const args = [":app:testDebugUnitTest", "--tests", "*CloudInteropTest.crossDevice", "--rerun", "--console=plain"];
    if (process.env.VERBA_GRADLE_OFFLINE === "1") args.push("--offline");
    const win = process.platform === "win32";
    const p = spawnSync(win ? "cmd.exe" : "./gradlew", win ? ["/d", "/c", "gradlew.bat", ...args] : args, {
      cwd: join(__dirname, "../android_native"), windowsHide: true, stdio: "inherit",
      env: { ...process.env, VERBA_CLOUD_TEST_DIR: dir },
    });
    if (p.status !== 0) throw p.error || Error("Android cloud interop failed");
    return JSON.parse(fs.readFileSync(join(dir, "mobile.json"), "utf8"));
  } finally {
    for (const name of ["input.json", "mobile.json"]) fs.rmSync(join(dir, name), { force: true });
    fs.rmdirSync(dir);
  }
}
async function exercise(url, invite, managed, inbox) {
  const web = VerbaCloud.connect(url);
  const cfg = { url, username: "study-" + randomUUID().slice(0, 10), password: randomUUID() };
  if (!managed) cfg.secret = "三端🌱" + randomUUID();
  if (managed) {
    const email = cfg.username + "+mobile@example.org";
    assert.equal(await web.emailRequired(), true);
    const mail = inbox();
    await web.emailCode(invite, email);
    const received = await mail;
    assert.equal(received.email, email);
    await web.signIn(cfg.username, cfg.password, "Web", invite, email, received.pin);
    cfg.username = email; // Both independent native clients must resolve this verified alias.
  } else {
    await web.signIn(cfg.username, cfg.password, "Web", invite);
  }
  // Only legacy clients exchange a user-supplied passphrase through the fixture.
  const key = managed ? await web.accountSecret() : cfg.secret;
  const io = {
    doc: VerbaSync.buildPayload(sample.snapshot, { ...sample.web_records,
      notes: [{ uid: "shared", note: "original note", updated_at: 1, deleted: false }] }),
    read() { return this.doc; }, commit(next) { this.doc = next; }, current: () => true, confirm: () => true,
  };
  const run = () => VerbaCloud.synchronize(web, key, io, { repeat: key });
  const decode = wire => VerbaSync.decryptPayload(wire, key);
  assert.ok((await run()).sent);
  const qtCopy = await decode(qt(cfg));
  assert.equal(qtCopy.web_records.notes[0].deleted, true);
  assert.equal(VerbaCloud.business((await web.pull(key)).payload), VerbaCloud.business(qtCopy));
  const mobile = android(cfg);
  const restored = await decode(mobile);
  assert.equal(restored.web_records.notes[0].note, "original note");
  assert.deepEqual(restored.snapshot.vocabulary.map(r => r.term).sort(), ["address", "desktop", "mobile"]);
  assert.equal((await run()).sent, false, "unchanged Web content must not create a version");
  assert.equal(VerbaCloud.business(io.doc), VerbaCloud.business(restored));
  const final = await decode(qt({ ...cfg, mobile }));
  assert.equal(VerbaCloud.business(final), VerbaCloud.business(restored));
  assert.equal((await web.history()).length, 4);
  assert.equal((await web.devices()).devices.length, 1);
  await web.logout();
  console.log((managed ? "Account" : "Legacy") + " Web → Qt → Android → Web + Qt: signup, independent sessions, encrypted CAS, tombstone recovery and four stable versions passed.");
}
(async () => {
  await withCloud([], ({url, invites, inbox}) => exercise(url, invites[0], true, inbox), {mail:true});
  await withCloud([], ({url, invites}) => exercise(url, invites[0], false));
})().catch(error => { console.error(error); process.exitCode = 1; });
