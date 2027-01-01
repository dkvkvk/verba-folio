// Complete a round inside the local shell, using the same SRS and backup records as the rest of the app.
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { serve, inspectView } = require("./check-responsive-browser.cjs");
global.window = globalThis;
require("../web/sample-papers.js");
const paper = VERBA_SAMPLE_PAPERS[0];
const [first, second] = paper.questions;
const key = "verba_folio_web_state_v1";
const attempt = (q, correct = false) => ({
  uid: q.uid, chosen: correct ? q.answer : "A", is_correct: Number(correct), submitted_at: q.q_no,
});
const draft = {
  paper_key: paper.paper_key, uid: paper.tasks[0].uid, type: "translation", draft: "A draft",
  rubric_checks: [1], ai_feedback: "Stale feedback", updated_at: 200, reflection: "Keep this",
};

async function exercise(browser, base, width, vocabulary, records, check) {
  const context = await browser.newContext({ viewport: { width, height: 700 }, colorScheme: "dark" });
  const errors = [];
  try {
    await context.route("https://**", route => route.abort());
    await context.addInitScript(({ key, vocabulary, records }) => {
      if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({
        page: "today", exam: "cet6", onboardingVersion: 99, starterVocabLoaded: true, starterPhonesVersion: 1,
        snapshot: { vocabulary }, webRecords: records,
      }));
    }, { key, vocabulary, records });
    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(base + "?page=today");
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    const launch = minutes => page.locator('[data-round-minutes="' + minutes + '"]').click();
    const dialog = page.locator(".smart-round[open]");
    const click = name => dialog.getByRole("button", { name, exact: true }).click();
    const stored = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), key);
    const audit = async () => {
      const view = await page.evaluate(inspectView, ".round-launch, .smart-round[open], .round-passage");
      assert.equal(view.overflow, 0);
      assert.deepEqual(view.localOverflow, []);
      assert.deepEqual(view.misses, []);
      assert.ok(view.checked > 0);
    };
    await audit();
    await check({ page, context, dialog, launch, click, stored, audit });
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

async function threeSteps({ page, launch, click, dialog, stored, audit }) {
  await launch(10);
  await dialog.locator(".round-flip").click();
  await audit();
  await click("认识");
  await click("继续下一项");
  assert.match(await dialog.innerText(), /高频错因 · 长难句误解/);
  assert.match(await dialog.innerText(), /第 47 题/);
  await dialog.locator('[data-answer="B"]').click();
  await click("下一题");
  await dialog.locator('[data-answer="A"]').click();
  await dialog.locator('.mistake-tags [value="location"]').check();
  await audit();
  await click("继续下一项");
  assert.equal(await dialog.locator("textarea").inputValue(), draft.draft);
  assert.match(await dialog.innerText(), /公共图书馆/);
  await dialog.locator("textarea").fill("My revised translation.");
  await audit();
  await click("完成练习");
  assert.match(await dialog.innerText(), /本轮小结[\s\S]*用时 \d+:\d+ · 温故 1 词 · 客观题正确率 50%（1\/2）/);
  await click("返回今日日课");
  await page.locator("[data-round-status]").filter({ hasText: "本轮已完成" }).waitFor();
  assert.match(await page.locator("main").innerText(), /今天已完成练习/);
  const { snapshot, page: current, webRecords } = await stored();
  assert.equal(current, "today");
  assert.equal(snapshot.vocabulary[0].stage, 1);
  assert.ok(snapshot.vocabulary[0].reviewed_at);
  assert.equal(snapshot.vocabulary[1].reviewed_at, 0);
  assert.equal(webRecords.attempts.length, 4);
  assert.equal(webRecords.mastery.find(row => row.uid === second.uid).resolved, true);
  assert.deepEqual(webRecords.mistakeTags[first.uid].tags, ["location"]);
  const [result] = webRecords.compositions;
  assert.equal(result.draft, "My revised translation.");
  assert.ok(result.completed_at);
  assert.equal(result.reflection, draft.reflection);
  assert.equal(result.ai_feedback, "");
  await page.reload();
  await page.locator("[data-round-status]").filter({ hasText: "本轮已完成" }).waitFor();
}

async function offlineReading({ page, context, launch, click, dialog, stored, audit }) {
  // The optional dictionary is fetched only on demand. Cancellation must not mark a round complete.
  await launch(20);
  await dialog.locator(".round-flip").waitFor();
  assert.match(await dialog.innerText(), /熟词僻义 · 1 \/ 15/);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  assert.equal(await page.locator("[data-round-status]").textContent(), "");
  await context.setOffline(true);
  await page.reload();
  await launch(10);
  for (let i = 0; i < 5; i++) {
    await dialog.locator(".round-flip").click();
    await click("认识");
  }
  await click("继续下一项");
  assert.match(await dialog.innerText(), /继续阅读[\s\S]*第 47 题/);
  await audit();
  await dialog.locator('[data-answer="B"]').click();
  await click("查看本轮小结");
  assert.match(await dialog.innerText(), /温故 5 词 · 客观题正确率 100%（1\/1）/);
  await click("返回今日日课");
  await dialog.waitFor({ state: "detached" });
  const { webRecords, snapshot } = await stored();
  assert.equal(webRecords.attempts.length, 2);
  assert.equal(webRecords.attempts[1].round_finished, true);
  assert.equal(snapshot.vocabulary.length, 0);
  const payload = await page.evaluate(({ snapshot, webRecords }) => {
    const json = JSON.stringify(VerbaSync.buildPayload(snapshot, webRecords));
    return VerbaSync.parseBackup(json);
  }, { snapshot, webRecords });
  assert.equal(payload.snapshot.vocab_study.book_progress.polysemy.learned.length, 5);
}

async function conflict({ page, context, launch, dialog, stored }) {
  await launch(15);
  await dialog.locator(".round-flip").click();
  await dialog.locator('[data-grade="forgot"]').click();
  await dialog.getByRole("button", { name: "继续下一项" }).click();
  await dialog.locator("textarea").waitFor();
  const peer = await context.newPage();
  await peer.goto(page.url());
  await peer.evaluate(key => {
    const state = JSON.parse(localStorage.getItem(key));
    Object.assign(state.webRecords.compositions[0], { draft: "From another tab", updated_at: Date.now() / 1000 });
    localStorage.setItem(key, JSON.stringify(state));
  }, key);
  await dialog.locator("textarea").fill("A concurrent change");
  await dialog.locator("article [role=status]").filter({ hasText: "另一处已更新草稿" }).waitFor();
  assert.equal(await dialog.getByRole("button", { name: "完成练习" }).isDisabled(), true);
  assert.equal((await stored()).webRecords.compositions[0].draft, "From another tab");
  // A newly started mock must hide practice material in all other open tabs.
  await peer.evaluate(() => localStorage.setItem("verba-folio-exam-v1", JSON.stringify({ id: "elsewhere" })));
  await page.getByRole("dialog", { name: "模考进行中" }).waitFor();
  await page.locator(".smart-round").waitFor({ state: "detached" });
  assert.equal(await page.locator("main .round-launch").count(), 0);
}

async function interruption({ page, launch, click, dialog, stored, audit }) {
  await page.setViewportSize({ width: 375, height: 667 });
  await page.goto(new URL("./", page.url()).href);
  await page.locator(".folio-start").click();
  await launch(10);
  await dialog.locator(".round-flip").click();
  const term = await dialog.locator(".round-flip b").evaluate(el => [el.clientHeight, parseFloat(getComputedStyle(el).lineHeight)]);
  assert.ok(term[0] <= term[1] + 1, "accommodation should fit on one line");
  await click("认识");
  const secondWord = await dialog.locator(".round-flip b").innerText();
  assert.match(await dialog.innerText(), /第 1 \/ 2 步[\s\S]*2 \/ 5/);
  await page.goBack();
  await dialog.waitFor({state: "detached"});
  const resume = page.getByRole("button", { name: /继续本轮/ });
  await resume.waitFor();
  assert.match(page.url(), /page=today/);
  await page.reload();
  await resume.click();
  assert.equal(await dialog.locator(".round-flip b").innerText(), secondWord);
  assert.match(await dialog.innerText(), /2 \/ 5/);
  for (let n = 1; n < 5; n++) {
    await dialog.locator(".round-flip").click();
    await click("认识");
  }
  await click("继续下一项");
  assert.match(await dialog.innerText(), /第 2 \/ 2 步/);
  await dialog.locator('[data-answer="A"]').click();
  const attempts = (await stored()).webRecords.attempts.length;
  await page.reload();
  await resume.click();
  await dialog.locator("[data-answer]:disabled").first().waitFor();
  assert.equal((await stored()).webRecords.attempts.length, attempts, "restoring feedback must not resubmit it");
  await audit();
  await click("下一题");
  await click("稍后继续");
  await resume.click();
  assert.equal(await dialog.locator("[data-answer]:disabled").count(), 0);
  await click("结束本轮");
  await dialog.waitFor({ state: "detached" });
  await page.locator('[data-round-minutes="15"]').waitFor();
  assert.equal(await resume.count(), 0);
  assert.equal(await page.locator("[data-round-status]").innerText(), "");
  assert.equal((await stored()).snapshot.vocabulary.filter(row => row.reviewed_at).length, 5);
}

async function counts({ page }) {
  const summary = page.locator(".daily-checklist summary");
  const first = await summary.textContent();
  assert.match(first, /0 \/ 2/);
  const steps = page.locator(".sprint-list");
  assert.match(await steps.textContent(), /5 张到期/);
  await page.click('[data-mobile-page="mistakes"]');
  await page.click('[data-mobile-page="today"]');
  assert.equal(await summary.textContent(), first);
  assert.match(await steps.textContent(), /5 张到期/);
  await page.click('[data-mobile-page="vocab"]');
  await page.click("#reveal-word-btn");
  await page.click('.rate-word[data-grade="3"]');
  assert.match(await page.locator("#vocab-personal-count").innerText(), /待复习 4 词 · 今日已练 1 · 词本共 5 词/);
  await page.click('[data-mobile-page="today"]');
  assert.match(await steps.textContent(), /4 张到期 · 今日已练 1/);
}

(async () => {
  const site = serve();
  let browser;
  try {
    await new Promise(resolve => site.listen(0, "127.0.0.1", resolve));
    const base = "http://127.0.0.1:" + site.address().port + "/";
    browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL,
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
    const cards = [{ term: "city", meaning: "城市", stage: 0, due: 0 }, { term: "future", meaning: "未来", due: 4102444800 }];
    await exercise(browser, base, 375, cards, { attempts: [attempt(first), attempt(second)], compositions: [draft],
      mistakeTags: { [second.uid]: { uid: second.uid, tags: ["syntax"], note: "", updated_at: 1234 } } }, threeSteps);
    await exercise(browser, base, 430, [], { attempts: [attempt(first, true)] }, offlineReading);
    await exercise(browser, base, 1024, cards, { compositions: [draft] }, conflict);
    const due = ["accommodation", "advance", "announce", "appointment", "approximately"].map(term =>
      ({ term, meaning: "住宿；住处", due: Date.now() / 1000, stage: 0 }));
    await exercise(browser, base, 390, due, {}, counts);
    await exercise(browser, base, 375, due, {}, interruption);
    console.log("Smart rounds: SRS, cause-based retries, drafts, offline reading, contrast, cross-tab edits and exam isolation passed.");
  } finally {
    await browser?.close();
    site.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
