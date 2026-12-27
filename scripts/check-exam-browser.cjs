// Exercise the actual built catalog, clipboard-free TSV and print flow in Chromium.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const {createServer} = require("node:http");
const {chromium} = require("playwright");

function silentWav() {
  const data = Buffer.alloc(1644);
  data.write("RIFF"); data.writeUInt32LE(data.length-8,4); data.write("WAVEfmt ",8);
  data.writeUInt32LE(16,16); data.writeUInt16LE(1,20); data.writeUInt16LE(1,22);
  data.writeUInt32LE(8000,24); data.writeUInt32LE(16000,28); data.writeUInt16LE(2,32); data.writeUInt16LE(16,34);
  data.write("data",36); data.writeUInt32LE(data.length-44,40);
  return data;
}

(async () => {
  const base = path.resolve(process.env.VERBA_WEB_ROOT || "web");
  require(path.join(base, "exam-kit.js"));
  const folder = path.join(base,"content","papers");
  const papers = (await fs.readdir(folder)).filter(p=>p.endsWith(".json"));
  assert.equal(papers.length,168);
  const complete = {cet4:0,cet6:0,kaoyan:0};
  const entries = Object.values(require(path.join(base, "exam-freq.json"))).flat();
  let sources = 0;
  for (const file of papers) {
    const p = JSON.parse(await fs.readFile(path.join(folder,file),"utf8"));
    for (const row of entries.filter(r=>r.paper_key === p.paper_key)) {
      assert.ok(ExamKit.sourceUid(p,row.example),p.paper_key+" "+row.term+" "+row.example);
      sources++;
    }
    if (!ExamKit.complete(p)) continue;
    const max = ExamKit.objective(p,{},true);
    assert.ok(p.exam==="kaoyan" ? max<=60 && max>0 : max===497, p.paper_key+" "+max);
    for (const [i] of ExamKit.stages(p.exam).entries()) {
      assert.ok(p.sections.some(q=>ExamKit.allowed(p.exam,i,q.type)), p.paper_key);
    }
    complete[p.exam]++;
  }
  assert.equal(sources,4500);
  console.log("Complete exam material:",complete,"Verified source links:",sources);
  assert.ok(complete.cet4>=40 && complete.cet6>=40 && complete.kaoyan>=35);
  const types = {".js":"text/javascript",".json":"application/json",".html":"text/html",".css":"text/css"};
  const server = createServer(async (req,res) => {
    try {
      const file = path.resolve(base,new URL(req.url,"http://localhost").pathname.slice(1) || "index.html");
      if (!file.startsWith(base+path.sep)) throw Error();
      const data = await fs.readFile(file);
      res.writeHead(200,{"Content-Type":types[path.extname(file)] || "application/octet-stream"}).end(data);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(ok => server.listen(0,"127.0.0.1",ok));
  const browser = await chromium.launch({channel:process.env.PLAYWRIGHT_CHROMIUM_CHANNEL});
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on("pageerror",e => { console.error(e); errors.push(e.message); });
    page.on("dialog",d => d.accept());
    await context.route("https://**",r=>r.abort());
    await page.goto("http://127.0.0.1:"+server.address().port+"/?page=workbench");
    const click = sel => page.locator(sel).first().click();
    await page.waitForSelector('#paper-picker option[value="cet4-2026-06-1"]',{state:"attached"});
    await page.selectOption("#paper-picker","cet4-2026-06-1");
    const existing = await context.newPage();
    await existing.goto(page.url());
    await existing.waitForSelector("#full-exam");
    await click("#full-exam");
    await existing.waitForSelector('dialog[aria-label="模考进行中"]');
    assert.equal(await existing.locator("#page-root .question-box, #page-root .video-guide").count(),0);
    await page.fill(".exam-dialog textarea","A persistent draft");
    assert.equal(await page.locator(".exam-dialog :is(.video-guide,fieldset,audio,[data-reading-structure])").count(),0);
    await page.reload();
    await page.waitForSelector(".exam-dialog textarea");
    assert.equal(await page.inputValue(".exam-dialog textarea"),"A persistent draft");
    await click(".exam-dialog [data-next]");
    await page.waitForSelector(".exam-dialog [data-play]");
    assert.equal(await page.locator(".exam-dialog fieldset").count(),25);
    assert.equal(await page.locator("#page-root .video-guide, #page-root .question-box").count(),0);
    await page.setInputFiles(".exam-dialog [data-file]",{name:"test.wav",mimeType:"audio/wav",buffer:silentWav()});
    await click(".exam-dialog [data-play]");
    await page.waitForFunction(()=>document.querySelector("[data-play]")?.textContent === "已播放");
    assert.ok(await page.isDisabled("[data-play]"));
    const second = await page.context().newPage();
    await second.goto(page.url());
    await second.waitForSelector('dialog[aria-label="模考进行中"]',{timeout:12000});
    assert.equal(await second.locator(".exam-dialog [data-play]").count(),0);
    await second.close();
    await page.reload();
    await page.waitForSelector(".exam-dialog [data-play]");
    assert.ok(await page.isDisabled("[data-play]"));
    assert.equal(await page.locator(".exam-dialog [data-file], .exam-dialog audio").count(),0);
    await click('.exam-dialog input[type="radio"]');
    await click(".exam-dialog [data-next]");
    assert.equal(await page.locator(".exam-dialog [data-play]").count(),0);
    assert.equal(await page.locator("[data-collocations], .collocation-hit, .mistake-tags, .chunk-card").count(), 0);
    assert.equal(await page.evaluate(() => performance.getEntriesByType("resource").some(e => e.name.endsWith("collocations.json"))), false);
    // The warning and automatic hand-in must also work after a suspend or process restart.
    async function reloadLastStage(elapsed) {
      await page.evaluate(seconds => {
        const key = "verba-folio-exam-v1";
        const state = JSON.parse(localStorage.getItem(key));
        state.since = Date.now()/1000 - seconds;
        localStorage.setItem(key,JSON.stringify(state));
      },elapsed);
      await page.reload();
    }
    await reloadLastStage(3910);
    await page.waitForFunction(()=>document.querySelector("[data-warning]")?.textContent.includes("5 分钟"));
    await reloadLastStage(4201);
    await page.waitForSelector(".exam-dialog .video-guide");
    await existing.waitForSelector('dialog[aria-label="模考进行中"]',{state:"detached"});
    await existing.close();
    assert.match(await page.innerText(".exam-dialog"),/阅读与翻译 70:00 \/ 70:00/);
    const reason = page.locator(".exam-dialog .mistake-tags [value=syntax]").first();
    await reason.check();
    assert.match(await page.innerText(".exam-dialog"),/中途续考/);
    assert.match(await page.innerText(".exam-dialog"),/写译待自评/);
    await click("[data-assess] summary");
    await click("[data-score]");
    assert.match(await page.innerText(".exam-dialog"),/总分估算/);
    assert.ok(await reason.isChecked());
    await click(".exam-dialog [data-close]");
    await click(".nav-item[data-page=analytics]");
    await page.waitForSelector("[data-chart] svg circle",{state:"attached"});
    // A second device may have only the synced archive, without the paper cache.
    const remote = await browser.newContext({storageState:await context.storageState(),serviceWorkers:"block"});
    await remote.route("**/content/papers/**",route=>route.abort());
    await remote.route("https://**",route=>route.abort());
    const local = await remote.newPage();
    local.setDefaultTimeout(12000);
    local.on("pageerror",e=>errors.push(e.message));
    local.on("dialog",d=>d.accept());
    await local.goto("http://127.0.0.1:"+server.address().port+"/?page=analytics");
    await local.locator("[data-chart] [data-row]").first().click();
    await local.waitForSelector(".exam-dialog [data-assess]");
    assert.match(await local.innerText(".exam-dialog"),/原卷尚未缓存/);
    assert.doesNotMatch(await local.innerText(".exam-dialog"),/错题复盘 · 0 题/);
    await local.click("[data-assess] summary");
    assert.match(await local.innerText(".exam-dialog"),/A persistent draft/);
    await local.click("[data-score]");
    await local.click(".exam-dialog [data-close]");
    await local.evaluate(()=>localStorage.setItem("verba-folio-exam-v1",JSON.stringify({
      id:"resume",paper_key:"missing-paper",exam:"cet4",drafts:{writing:"retained"}
    })));
    await local.reload();
    await local.waitForSelector('dialog[aria-label="模考原卷未缓存"]');
    assert.equal(await local.locator("#page-root .question-box").count(),0);
    assert.equal(await local.evaluate(()=>JSON.parse(localStorage.getItem("verba-folio-exam-v1")).drafts.writing),"retained");
    await local.getByRole("button",{name:"放弃本次模考"}).click();
    await local.waitForFunction(()=>localStorage.getItem("verba-folio-exam-v1")===null);
    await remote.close();
    await page.evaluate(()=> { window.print=()=>{}; });
    await page.selectOption("[data-mode].select-control", "review");
    await click("main [data-print]");
    await page.waitForSelector("#exam-print article",{state:"attached"});
    assert.match(await page.textContent("#exam-print"), /防坑重点 Top 3/);
    await page.emulateMedia({media:"print"});
    assert.equal(await page.isVisible("#sidebar"),false);
    assert.ok((await page.pdf()).length>1000);
    await page.emulateMedia({media:"screen"});
    await page.evaluate(()=>window.dispatchEvent(new Event("afterprint")));
    await click(".nav-item[data-page=vocab]");
    await click("[data-vocab-tab=books]");
    await click("#exam-frequency");
    await page.waitForSelector(".exam-dialog [data-entries] article");
    await click(".exam-dialog [data-add]");
    await click(".exam-dialog [data-book]");
    await page.waitForSelector("#vocab-chapter-info");
    await page.goto("http://127.0.0.1:"+server.address().port+"/?page=vocab");
    await page.waitForSelector("#vocab-chapter-info");
    assert.match(await page.innerText(".vocab-chapter"),/真题高频 50/);
    await click("#vocab-personal");
    await click("#vocab-library-open");
    await click(".library-transfer summary");
    await page.selectOption("#vocab-library-formats","enhanced");
    const file = page.waitForEvent("download");
    await click(".exam-dialog [data-save]");
    const tsv = await fs.readFile(await (await file).path(),"utf8");
    assert.match(tsv,/example\tfrequency\tnote/);
    assert.match(tsv,/高频未掌握/);
    assert.match(tsv,/考频_\d+/);
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); server.close(); }
})().catch(e=>{console.error(e); process.exitCode=1;});
