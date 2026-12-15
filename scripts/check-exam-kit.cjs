const test = require("node:test");
const assert = require("node:assert/strict");
global.window = globalThis;
for (const name of ["vocab-core","vocab-study","sync","study-tools","exam-kit"]) require("../web/"+name+".js");
const K = ExamKit, sync = VerbaSync;
const index = require("../web/exam-freq.json");

test("frequency contexts resolve to real questions, shared passages, tasks and transcripts", () => {
  const paper = {passage:"A line\n from the original.",
    transcript:"Listen carefully.", sections:[{id:"listen",type:"listening"},{id:"read",type:"reading1",passages:[[0,26]]}],
    questions:[{uid:"a",section_id:"listen"},{uid:"b",section_id:"read"},{uid:"c",section_id:"read",options:["A. the answer"]}],
    tasks:[{uid:"d",prompt:"Write an essay."}]};
  for (const [text,uid] of [["…line from the…","b"],["Listen carefully.","a"],["the answer","c"],
    ["Write an essay.","d"],["unknown",""],["",""]]) assert.equal(K.sourceUid(paper,text),uid);
});

test("strict phase isolation, one-shot audio, wall time catches up across a restart", () => {
  for (const exam of ["cet4","cet6"]) {
    const s = K.start({ exam },"run",10);
    assert.equal(K.allowed(exam,s.phase,"writing"),true);
    assert.equal(K.allowed(exam,s.phase,"translation"),false);
    assert.equal(K.consume(s,11),false);
    K.advance(s,110,true);
    assert.equal(K.allowed(exam,s.phase,"writing"),false);
    assert.equal(K.allowed(exam,s.phase,"listening"),true);
    assert.equal(K.consume(s,111),true);
    assert.equal(K.consume(JSON.parse(JSON.stringify(s)),112),false);
    const limit = exam === "cet4" ? 1500 : 1800;
    K.advance(s,110+limit);
    assert.equal(K.allowed(exam,s.phase,"listening"),false);
    assert.equal(K.allowed(exam,s.phase,"translation"),true);
    assert.equal(K.advance(s,20000),true);
    assert.deepEqual(s.used,[100,limit,4200]);
  }
  const s = K.start({exam:"kaoyan"},"run",0);
  assert.equal(K.advance(s,10799),false);
  assert.equal(K.advance(s,10800),true);
});

test("710 and 100: weighted sections and pending versus zero self-assessment", () => {
  const build = counts => Object.entries(counts).flatMap(([section,n]) =>
    Array.from({length:n}, (_,i)=>({section,uid:section+i,answer:"A"})));
  const cet = {exam:"cet4",questions:build({listening:25,cloze:10,matching:10,reading1:5,reading2:5})};
  assert.equal(K.objective(cet,{listening0:"A",listening15:"A",cloze0:"A"}),24.85);
  assert.equal(K.objective(cet,{},true),497);
  const all = Array(5).fill(3), zero = Array(5).fill(0);
  assert.equal(K.total({exam:"cet6",objective:497}),undefined);
  assert.equal(K.total({exam:"cet6",objective:497,writing:all,translation:all}),710);
  assert.deepEqual(K.breakdown(cet,{exam:"cet4", answers:{listening0:"A",cloze1:"A"},writing:all}),
    [["听力",7.1,248.5],["阅读",3.55,248.5],["写作",106.5,106.5],["翻译",null,106.5]]);
  const grad = {exam:"kaoyan",questions:build({cloze:20,reading1:20,matching:5})};
  assert.equal(K.objective(grad,{},true),60);
  assert.equal(K.objective(grad,{cloze5:"A",matching1:"A"}),2.5);
  for (const [paper_key,score] of [["2024-kaoyan-1",90],["2024-kaoyan-2",85]]) {
    const r = {exam:"kaoyan",paper_key,objective:60,writing:all};
    assert.equal(K.total({...r,translation:zero}),score);
    assert.equal(K.total({...r,translation:all}),100);
  }
});

test("real concordance, per-period counts and SRS exclusion", () => {
  for (const exam of Object.keys(K.exams)) {
    const rows = index[exam];
    assert.equal(rows.length,1500);
    assert.ok(rows.every(r => r.count===Object.values(r.years).reduce((n,c)=>n+c,0) && r.example && r.meaning && r.paper_key));
    assert.equal(K.book(rows,200).length,200);
    assert.equal(VerbaVocabCore.dictionaryWords(K.book(rows,50)).length,50);
  }
  const rows = ["work","example","school"].map((term,i) => ({term,years:{"2020-12":10,"2025-06":i+1}}));
  assert.deepEqual(K.frequency(rows,[{term:"School",stage:3}],3,2,true,2026).map(x=>[x.term,x.count]),[["example",2]]);
});

test("print and Anki escape untrusted input, no answers in test edition", () => {
  const data = {exam:"cet4",days:7,now:100,modules:["wrong","highlights","words","writing"],cards:[],entries:[],
    records:{attempts:[{uid:"q",submitted_at:90,is_correct:0}],
      highlights:[{text:"<img>",paper_key:"cet4-x",note:"secret",updated_at:99,color:"green"}],
      compositions:[{exam:"cet4",paper_key:"cet4-x",draft:"secret",selfScore:12,updated_at:95}]},
    wrong:[{paper_key:"cet4-x",uid:"q",q_no:1,stem:"<script>",answer:"A",explanation:"secret"}]};
  for (const format of ["html","md"]) {
    const blind = K.render(K.sheet(data),format);
    assert.doesNotMatch(blind,/secret|<script>|<img>|答案/);
    assert.match(blind,/&lt;script&gt;/);
    assert.match(K.render(K.sheet({...data,solutions:true}),format),/secret/);
  }
  for (const op of "=+-@") {
    const card = {term:"word",meaning:"\t"+op+"cmd\nfoo",note:op+"cmd"};
    const line = K.anki([card],index.cet4,{}).split("\n")[1].split("\t");
    assert.equal(line.length,7);
    assert.equal(line[1],"'"+op+"cmd foo");
    assert.equal(line.at(-1),"'"+op+"cmd");
    assert.equal(VerbaStudyTools.wordExport([card],"tsv").split("\n")[1].split("\t")[2],line[1]);
  }
});

test("examSims deterministic LWW, legacy import and AES-GCM roundtrip", async () => {
  const row = {id:"a",paper_key:"cet4-a",exam:"cet4",objective:25,updated_at:10,submitted_at:5};
  const payload = x=>sync.buildPayload({vocabulary:[],study:null},{examSims:x},"");
  const a = payload([row]), b=payload([{...row,total:90},{...row,id:"b"}]);
  const merge = (x,y)=>sync.mergeState(x.snapshot,x.web_records,y);
  const result = merge(a,b);
  assert.deepEqual(result,merge(b,a));
  assert.equal(result.web_records.examSims[0].total,90);
  assert.deepEqual(merge(result,{...a,web_records:{}}),result);
  assert.equal(merge(result,payload([{...row,updated_at:15}])).web_records.examSims[0].total,undefined);
  const stored = payload(result.web_records.examSims);
  const encrypted = await sync.encryptPayload(stored,"test-exam-2026");
  const back = await sync.decryptPayload(encrypted,"test-exam-2026");
  assert.deepEqual(sync.parseBackup(JSON.stringify(back)).web_records.examSims,stored.web_records.examSims);
});

test("cross-platform examSims vector keeps the entire winning revision and tagged card",async () => {
  const fixture = require("../android_native/app/src/test/resources/exam-sync-vector.json");
  const {payload, passphrase} = fixture;
  const archive = await sync.parseBackupAsync(JSON.stringify(fixture.envelope),passphrase);
  await assert.rejects(sync.parseBackupAsync(JSON.stringify(fixture.envelope),passphrase+"-wrong"));
  assert.deepEqual(archive,payload);
  const row = archive.web_records.examSims[0];
  assert.equal(K.total(row),row.total);
  const losing = {...row, writing:[2,3,3,2,3], translation:[3,2,2,3,2], drafts:{"cet4-2025-12-1:writing:1":"A"}};
  const incoming = sync.buildPayload({vocabulary:[],study:null},{examSims:[losing]},"");
  const merge = (x,y) => sync.mergeState(x.snapshot,x.web_records,y);
  const result = merge(archive,incoming);
  assert.deepEqual(result,merge(incoming,archive));
  assert.deepEqual(result.web_records.examSims,[row]);
  assert.deepEqual(result.snapshot.vocabulary[0].tags,["高频未掌握"]);
  assert.ok(!("examSims" in sync.buildPayload({vocabulary:[],study:null},{},"").web_records));
  for (const patch of [{used:["30"]},{writing:[4,3,3,3,3]},{total:null},{answers:[]},{drafts:{x:2}},{resumed:"false"}]) {
    const broken = {...archive,web_records:{examSims:[{...row,...patch}]}};
    assert.throws(()=>sync.parseBackup(JSON.stringify(broken)),/examSims/);
  }
});

test("manual mastery, booklet date boundaries and native notes in a tagged Anki export", () => {
  const entries = index.cet4.slice(0,55);
  const [first,second] = entries;
  const cleared = {[first.term]:{value:true}, [second.term]:{value:false}};
  assert.equal(K.frequency(entries,[],0,1,true,2026,cleared)[0].term,second.term);
  assert.equal(K.frequency(entries,[],0,1,false,2026,cleared)[0].term,first.term);
  const args = {exam:"cet4",modules:["words"],records:{},cards:[],entries,cleared};
  const printed = K.sheet(args)[0].rows;
  assert.equal(printed.length,50);
  assert.equal(printed[0][0],second.term);
  const card = {term:second.term,meaning:"current",contexts:[{uid:"freq"},{uid:"one"}],updated_at:3};
  assert.deepEqual(K.sheet({...args,cards:[card],now:4+86400*7,days:7}),[]);
  assert.equal(K.sheet({...args,cards:[card],now:3+86400*7,days:7})[0].rows.length,1);
  const out = K.anki([card],entries,{},["note","frequency"],[{uid:"one",text:"\ufeff\t=1+1\nx"}]);
  assert.match(out,/\t'=1\+1 x\t考频_\d+\n$/);
});

test("a shared reading passage prints once and listening text is unlocked only in the review edition",()=>{
  const passage = "Unique passage with <HTML> & details.";
  const paper_key = "cet4-demo";
  const paper = {paper_key,passage,transcript:"private transcript",
    sections:[{id:"reading1",title:"仔细阅读",passages:[[0,passage.length]]},{id:"listening",passages:[]}]};
  const wrong = ["reading1","listening","reading1"].map((section,i)=>({
    paper_key, section, section_id:section, uid:"q"+i, q_no:i+1, stem:"prompt", options:["A. first","B. second"],
    answer:"B", explanation:"private solution"
  }));
  const data = {exam:"cet4",records:{},papers:[paper],wrong,modules:["wrong"]};
  const testCopy = K.render(K.sheet(data),"html");
  assert.equal(testCopy.match(/Unique passage/g).length,1);
  assert.match(testCopy,/&lt;HTML&gt; &amp; details/);
  assert.doesNotMatch(testCopy,/private|答案/);
  assert.match(K.render(K.sheet({...data,solutions:true}),"md"),/private transcript/);
});
