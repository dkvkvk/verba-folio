// v4.1 offline reading, mistake attribution and safe updates.
const assert = require("node:assert/strict");
const test = require("node:test");
const { readFileSync } = require("node:fs");
const path = require("node:path");
global.window = globalThis;
for (const name of ["vocab-core","vocab-study","sync","state-storage","study-tools","paper-builder",
  "collocations","exam-kit","experience"]) require("../web/" + name + ".js");
const tags = VerbaMistakeTags, chunks = VerbaCollocations, tools = VerbaStudyTools, sync = VerbaSync;
const vector = require("./fixtures/v41-mistake-tags.json");
const words = require("../web/collocations.json");
const snapshot = vector.legacy.snapshot;
const payload = dict => sync.buildPayload(snapshot, { mistakeTags: dict }, "");
const combine = (a,b) => sync.mergeState(snapshot, payload(a).web_records, payload(b)).web_records.mistakeTags;

test("shared offline asset: unique, well-formed and directly matchable entries", () => {
  const db = chunks.compile(words);
  assert.ok(db.items.length >= 400);
  assert.equal(new Set(db.items.map(r => r.expr.toLowerCase())).size, db.items.length);
  assert.deepEqual([...new Set(db.items.map(r => r.kind))].sort(), ["collocation","polysemy"]);
  for (const row of db.items) {
    assert.match(row.key, /^[a-z0-9_-]+$/);
    assert.ok(row.exams.every(exam => ["cet4","cet6","kaoyan"].includes(exam)));
    for (const name of ["expr","common","examMeaning","example"]) {
      assert.equal(row[name].trim(), row[name]);
      assert.doesNotMatch(row[name], /[\x00-\x1f<>]/);
    }
    const example = row.expr.replace("...", "a change");
    const [hit] = chunks.match(example,db);
    assert.equal(hit?.item.key, row.key, example);
    assert.deepEqual([hit.start,hit.end], [0,example.length]);
  }
  assert.throws(() => chunks.compile({version:1, items:[words.items[0], words.items[0]]}));
});

test("whole words, case, gap bounds, punctuation, surrogate offsets, longest match", () => {
  const make = expr => ({...words.items[0],key:expr,expr,exams:["cet6"]});
  const db = chunks.compile({version:1, items:["account","account for","give rise to","attribute ... to","address","a.*"].map(make)});
  const text = "💡 We ADDRESS a problem; account\tfor this. Give rise to, attribute its sharp rise to demand.";
  assert.deepEqual(chunks.match(text,db).map(h => text.slice(h.start,h.end)),
    ["ADDRESS","account\tfor","Give rise to","attribute its sharp rise to"]);
  assert.deepEqual(chunks.match("xaddress address2 aZZ _address give rise\nto attribute to attribute one two three four five six to",db),[]);
  assert.deepEqual(chunks.match(text, db, "cet4"), []);
  assert.deepEqual(chunks.match("attribute one. Two to",db), []);
});

test("optional UID map converges, preserves tombstones, imports legacy and AES-GCM backups", async () => {
  assert.ok(!("mistakeTags" in payload({}).web_records));
  assert.ok(!("mistakeTags" in sync.parseBackup(JSON.stringify(vector.legacy)).web_records));
  const result = combine(vector.local,vector.remote);
  assert.deepEqual(result, combine(vector.remote,vector.local));
  assert.deepEqual(result, combine(result,vector.local));
  for (const [uid, side] of Object.entries(vector.winners)) {
    assert.deepEqual(result[uid], {deleted:false, ...vector[side][uid]});
  }
  const source = payload(result);
  assert.deepEqual(sync.mergeState(snapshot, source.web_records, vector.legacy).web_records.mistakeTags, result);
  const restore = await sync.parseBackupAsync(await sync.serializeBackupAsync(source, vector.passphrase), vector.passphrase);
  assert.deepEqual(restore.web_records.mistakeTags, result);
  assert.deepEqual(sync.parseBackup(JSON.stringify(restore)), source);
  assert.deepEqual(sync.diffSyncPreview(snapshot, {}, source).incoming.mistakeTags, {added:Object.keys(result).length, updated:0});
  const tab = { snapshot, webRecords:payload(vector.local).web_records, customPapers:[] };
  VerbaStateStorage.reconcile(tab, {snapshot, webRecords:{}}, {snapshot, webRecords:payload(vector.remote).web_records});
  assert.deepEqual(tab.webRecords.mistakeTags, result);
});

test("canonical tag order, code-point note limit, strict backup keys and prototype safety", () => {
  const q = {uid:"q", tags:["careless","location","syntax","careless"], updated_at:1, note:"  " + "🙂".repeat(127)};
  const row = payload({q}).web_records.mistakeTags.q;
  assert.deepEqual(row.tags, ["location","syntax","careless"]);
  assert.equal(row.note, "🙂".repeat(120));
  const proto = payload({["__proto__"]:{...q,uid:"__proto__"}}).web_records.mistakeTags;
  assert.ok(Object.hasOwn(proto,"__proto__"));
  assert.equal({}.uid, undefined);
  for (const invalid of [[q],null,{u:q},{" ":{...q,uid:" "}},{"a\0":{...q,uid:"a\0"}},
    {q:{...q,note:"a\0b"}},{q:{...q,note:"\ud800"}},{q:{...q,updated_at:-1}},{q:{...q,tags:["not-a-tag"]}}]) {
    const faulty = {...vector.legacy,web_records:{mistakeTags:invalid}};
    assert.throws(() => sync.parseBackup(JSON.stringify(faulty)), /mistakeTags/);
    assert.throws(() => sync.mergeState(snapshot,{},faulty), /mistakeTags/);
  }
});

test("cause-filtered assembly, distribution, weekly Markdown and solution-only booklet", () => {
  const records = payload(combine(vector.local,vector.remote)).web_records;
  const all = Object.keys(records.mistakeTags).map(uid => ({ uid, exam:"cet6", paper_key:"paper",
    options:["A","B"], answer:"A", stem:"A question" }));
  records.attempts = all.map(q => ({uid:q.uid, submitted_at:1234, chosen:"B", is_correct:0}));
  const drill = tools.selectDrill(all, records, {}, {cause:"distractor",count:Infinity});
  assert.deepEqual(drill.map(q => q.uid).sort(), ["paper::later","paper::ordering"]);
  assert.deepEqual(tools.selectDrill(all,records,{}, {cause:"location"}), []);
  assert.deepEqual(tools.selectDrill(all,records,{}, {cause:"distractor",exam:"cet4"}), []);
  assert.equal(tags.top(records).length,3);
  assert.equal(tags.top(records)[0].count,2);
  const week = tools.weeklyMarkdown(tools.activityDays(snapshot,records),records);
  assert.match(week,/防坑重点 Top 3/);
  assert.match(week,/干扰项\/偷换概念/);
  const sheet = solutions => ExamKit.sheet({records,wrong:all,exam:"cet6",modules:["wrong"],solutions});
  assert.match(ExamKit.render(sheet(true),"html"), /防坑重点 Top 3/);
  assert.doesNotMatch(ExamKit.render(sheet(false),"md"), /防坑重点/);
});

test("plain text reader round-trip, paragraphs, timing and no exam-mode bypass", () => {
  const raw = {id:"report",title:"Climate",level:"kaoyan",reading_only:true,
    passage:"  We can't.\r\n \r\n A well-known test. ",translation:"测试",category:"科技"};
  const result = tools.normalizePaper(raw);
  assert.equal(result.passage, "We can't.\n\nA well-known test.");
  assert.equal(result.words,5);
  assert.equal(tools.readingStats("word ".repeat(181)).minutes,2);
  assert.deepEqual(tools.normalizePaper(VerbaPaperBuilder.paperDocument(result)), result);
  assert.deepEqual(result.questions,[]);
  assert.equal(ExamKit.complete(result),false);
  for (const bad of [{passage:"中文"}, {passage:" "},{passage:"a".repeat(40001)}, {reading_only:false},
    {questions:[{}]}, {tasks:[{}]}, {transcript:"test"}, {category:"x".repeat(65)}, {passage:"abc\0"}]) assert.throws(() => tools.normalizePaper({...raw,...bad}));
});

test("version is shared; waiting worker never reloads on installation, during study, or after dismissal", async () => {
  assert.equal(sync.VERSION, payload({}).version);
  const html = readFileSync(path.join(__dirname,"../web/index.html"),"utf8");
  assert.match(html,/发现新版离线壳，点击刷新生效/);
  const buttons = {span:{textContent:"update"}, "[data-dismiss]":{}, "[data-refresh]":{}};
  const bar = {hidden:true, querySelector:key => buttons[key]};
  const registration = new EventTarget(), worker = new EventTarget();
  const posted = [];
  let blocked = true, reloads = 0;
  worker.controller = {};
  worker.register = async () => registration;
  global.document = {getElementById:()=>bar};
  global.location = {reload:()=>reloads++};
  try {
    VerbaExperience.bindUpdates(worker, () => !blocked);
    await Promise.resolve();
    assert.ok(bar.hidden);
    registration.installing = new EventTarget();
    registration.dispatchEvent(new Event("updatefound"));
    registration.waiting = {postMessage:m => posted.push(m)};
    registration.installing.dispatchEvent(new Event("statechange"));
    assert.equal(bar.hidden,false);
    buttons["[data-refresh]"].onclick();
    assert.deepEqual(posted,[]);
    buttons["[data-dismiss]"].onclick();
    assert.ok(bar.hidden);
    registration.installing.dispatchEvent(new Event("statechange"));
    assert.ok(bar.hidden);
    registration.waiting = {...registration.waiting};
    registration.installing.dispatchEvent(new Event("statechange"));
    assert.equal(bar.hidden,false);
    blocked = false;
    buttons["[data-refresh]"].onclick();
    assert.deepEqual(posted,["activate-when-alone"]);
    blocked = true;
    worker.dispatchEvent(new Event("controllerchange"));
    assert.equal(reloads,0);
    blocked = false;
    registration.waiting = null;
    buttons["[data-refresh]"].onclick();
    assert.equal(reloads,1);
  } finally { delete global.document; delete global.location; }
});
