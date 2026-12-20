// Real mobile viewports, local-only import and theme checks for the recent study tools.
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { serve, inspectView } = require("./check-responsive-browser.cjs");
const fixture = require("./fixtures/v42-archive.json");
const key = "verba_folio_web_state_v1";
const sample = fixture.web_records.attempts[0].paper_key;
const routes = {
  today:"[data-round-minutes]", vocab:"#vocab-mode", workbench:"#passage-area", studio:"#ws-random",
  mistakes:"#mistake-results .mistake-tags", analytics:"[data-print]", assistant:"#ai-prompt-input",
  sync:"#archive-overview", settings:"#set-preset",
};
let checked = 0, views = 0, min = Infinity;
const errors = [];

async function audit(page, name, scope = "") {
  const result = await page.evaluate(inspectView, scope);
  assert.ok(result.overflow <= 0, name + " has " + result.overflow + "px page overflow");
  assert.deepEqual(result.localOverflow, [], name + " clipped panel");
  assert.deepEqual(result.misses, [], name + " contrast below 4.5");
  assert.ok(result.checked > 0);
  min = Math.min(min, result.minimum);
  checked += result.checked;
  views++;
  const outside = await page.evaluate(() => {
    const nodes = document.querySelectorAll(".mobile-bar, .mobile-sync-state, dialog[open], dialog[open] > header");
    return [...nodes].filter(n => {
      const b = n.getBoundingClientRect();
      return b.width && (b.left < -1 || b.right > innerWidth + 1 || b.height > innerHeight + 1);
    }).map(n => n.className);
  });
  assert.deepEqual(outside, [], name + " action area outside viewport");
}

async function session(browser, width, height, preset, mode, existing, check) {
  const context = await browser.newContext({viewport:{width,height}, colorScheme:mode, hasTouch:true, isMobile:true});
  try {
    await context.route("https://**", r => r.abort());
    await context.addInitScript(({key,sample,preset,mode,initial}) => {
      if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({
        preset, exam:"cet6", starterVocabLoaded:true, starterPhonesVersion:1, onboardingVersion:99,
        ui:{selectedPaperId:sample}, activePaperKey:sample, webRecords:initial.web_records,
        snapshot:{...initial.snapshot, vocab_study:{settings:{theme_mode:{value:mode,at:1}}}},
      }));
      const network = Object.assign(new EventTarget(), {effectiveType:"4g", rtt:30});
      Object.defineProperty(navigator, "connection", {value:network,configurable:true});
    }, {key, sample, preset, mode, initial:existing ? fixture : {snapshot:{vocabulary:[]},web_records:{}}});
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on("pageerror", e => errors.push(e.message));
    await check(page, context);
  } finally {
    await context.close();
  }
}

async function backup(browser, base) {
  await session(browser,375,600,"notebook","dark",false,async (page,context) => {
    await page.goto(base + "?page=sync");
    const panel = page.locator("#archive-overview");
    const status = page.locator("#cloud-status-line");
    const stored = () => page.evaluate(key => {
      const {snapshot, webRecords} = JSON.parse(localStorage.getItem(key));
      return {snapshot, webRecords};
    }, key);
    await panel.waitFor();
    const encrypted = await page.evaluate(input => VerbaSync.serializeBackupAsync(input, "test-pass"), fixture);
    const upload = buffer => page.locator("#import-json-input").setInputFiles({
      name:"<img onerror=alert(1)>-".repeat(6) + ".json",mimeType:"application/json",buffer:Buffer.from(buffer),
    });
    const preview = page.getByRole("dialog",{name:"导入前变更预览"});
    const confirm = () => preview.getByRole("button",{name:"确认合并"}).click();
    const plain = JSON.stringify(fixture);
    const before = await stored();
    await upload(plain);
    await preview.waitFor();
    assert.equal(await preview.locator("img").count(), 0);
    assert.equal(await preview.locator(".merge-details dd").first().textContent(), "新增 1 · 更新 0");
    assert.equal(await preview.locator(".merge-details dt").count(), 11);
    assert.deepEqual(await stored(), before);
    await audit(page,"plain preview",".merge-preview, .merge-details");
    await preview.getByRole("button",{ name:"取消" }).click();
    await status.filter({hasText:"已取消备份导入"}).waitFor();
    assert.deepEqual(await stored(),before);

    await upload(plain);
    await preview.waitFor();
    await page.evaluate(key => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function(name,value) {
        if (name !== key) return set.call(this,name,value);
        Storage.prototype.setItem = set;
        throw new DOMException("quota test","QuotaExceededError");
      };
    },key);
    await confirm();
    await status.filter({hasText:"原有学习记录已保留"}).waitFor();
    assert.deepEqual(await stored(),before);
    assert.equal(await panel.locator("[data-count=vocabulary]").textContent(),"0");

    const pass = page.getByRole("dialog",{name:"解密学习备份"});
    async function enter(value) {
      await upload(encrypted);
      await pass.locator("input").fill(value);
      await pass.getByRole("button",{name:"解密并预览"}).click();
    }
    await enter("incorrect");
    await status.filter({hasText:"导入失败"}).waitFor();
    assert.equal(await preview.count(),0);
    assert.deepEqual(await stored(),before);
    await enter("test-pass");
    await preview.waitFor();
    assert.deepEqual(await stored(),before);
    const peer = await context.newPage();
    await peer.goto(base + "?page=sync");
    await peer.evaluate(key => {
      const s = JSON.parse(localStorage.getItem(key));
      s.snapshot.vocabulary.push({term:"prior",meaning:"原有",updated_at:20});
      localStorage.setItem(key,JSON.stringify(s));
    },key);
    await panel.locator("[data-count=vocabulary]").filter({hasText:"1"}).waitFor();
    await confirm();
    await status.filter({hasText:"请重新选择文件预览"}).waitFor();
    assert.deepEqual((await stored()).snapshot.vocabulary.map(c=>c.term),["prior"]);
    await peer.close();
    // Simulate a peer write that has reached storage but whose event is still pending.
    await upload(plain);
    await preview.waitFor();
    await page.evaluate(key => {
      const s = JSON.parse(localStorage.getItem(key));
      Object.assign(s.snapshot.vocabulary[0], {meaning:"变更后的释义",updated_at:31});
      localStorage.setItem(key,JSON.stringify(s));
    }, key);
    await confirm();
    await preview.waitFor({state:"detached"});
    await status.filter({hasText:"请重新选择文件预览"}).waitFor();
    assert.equal((await stored()).snapshot.vocabulary.length,1);
    await enter("test-pass");
    await preview.waitFor();
    await audit(page,"encrypted preview",".merge-preview, .merge-details");
    await confirm();
    await status.filter({hasText:"已合并导入备份"}).waitFor();
    assert.deepEqual(await panel.locator("[data-count]").allTextContents(),["2","1","1","1","1","1","1"]);
    assert.match(await panel.locator("[data-size]").textContent(), /[KM]iB/);
    assert.match(await panel.locator("[data-last]").textContent(), /尚未同步/);
    const merged = await stored();
    assert.equal(merged.snapshot.vocabulary.find(w=>w.term==="prior").meaning,"变更后的释义");
    assert.equal(merged.webRecords.examSims.length,1);
    assert.equal(merged.webRecords.compositions[0].draft,"An essay.");
    assert.ok(!JSON.stringify(merged).includes("test-pass"));
    await upload(plain);
    await preview.waitFor();
    assert.equal(await preview.locator(".merge-details dd").first().textContent(),"新增 0 · 更新 0");
    await page.keyboard.press("Escape");
    await preview.waitFor({state:"detached"});
    assert.deepEqual(await stored(),merged);
    await context.setOffline(true);
    await page.locator("#mobile-sync-badge").filter({hasText:"离线模式"}).waitFor();
    await audit(page,"offline synchronization","#archive-overview");
    await context.setOffline(false);
    await page.evaluate(() => {
      navigator.connection.effectiveType = "2g";
      navigator.connection.dispatchEvent(new Event("change"));
    });
    await page.locator("#mobile-sync-badge").filter({hasText:"网络较慢"}).waitFor();
    await audit(page,"weak connection","#archive-overview");
  });
}

async function narrow(browser, base, width, height, preset, mode) {
  await session(browser,width,height,preset,mode,true,async page => {
    for (const [route,selector] of Object.entries(routes)) {
      const name = [width,preset,mode,route].join(" ");
      await page.goto(base + "?page=" + route);
      await page.locator(selector).first().waitFor();
      assert.equal(await page.getAttribute("html","data-theme"),mode);
      assert.equal(await page.getAttribute("html","data-preset"),preset);
      await audit(page,name,route === "studio" ? ".ws-bar, .ws-list" : "");
      if (route === "vocab") {
        await page.locator("[data-vocab-tab=books]").click();
        await page.locator("#exam-frequency").click();
        await page.locator("[data-entries] article").first().waitFor();
        await audit(page,name+" frequency",".exam-dialog, [data-entries] article");
        await page.locator(".exam-dialog [data-close]").click();
      }
      if (route === "analytics") {
        await page.locator(".exam-history [data-row]").first().click();
        await page.locator(".exam-dialog [data-close]").waitFor();
        await audit(page,name+" report",".exam-dialog");
        await page.locator(".exam-dialog [data-close]").click();
      }
      if (route === "workbench") {
        await page.locator(".wb-tools summary").click();
        await page.locator("#import-reader-btn").click();
        await page.locator(".reader-form [name=title]").fill("A word in context");
        await page.locator(".reader-form [name=passage]").fill("Although we address a problem, we account for costs. An example follows.");
        await page.locator(".reader-form [type=submit]").click();
        await page.locator(".reader-study").waitFor();
        await page.locator("[data-collocations]").click();
        await page.locator('#passage-area [data-chunk="address"]').click();
        await page.locator(".chunk-card").waitFor();
        await audit(page,name+" polysemy",".chunk-card");
        const bounds = await page.locator(".chunk-card").boundingBox();
        assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= height + 1, name + " card bounds");
        await page.locator(".chunk-card .btn-quiet").click();
      }
    }
  });
}

(async () => {
  const site = serve();
  let browser;
  try {
    await new Promise(resolve => site.listen(0,"127.0.0.1",resolve));
    const base = "http://127.0.0.1:" + site.address().port + "/";
    browser = await chromium.launch({channel:process.env.PLAYWRIGHT_CHROMIUM_CHANNEL,
      executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE});
    await backup(browser,base);
    for (const [width,height] of [[375,667],[390,844],[412,915],[430,932]]) {
      for (const [preset,mode] of [["oxford","light"],["notebook","light"],["modern","dark"]]) {
        await narrow(browser,base,width,height,preset,mode);
      }
    }
    assert.deepEqual(errors,[]);
    console.log("Preview, cancellation, stale tabs, offline + weak connection:",views,"mobile views,",checked,
      "colors, minimum contrast",min.toFixed(2));
  } finally {
    await browser?.close();
    site.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
