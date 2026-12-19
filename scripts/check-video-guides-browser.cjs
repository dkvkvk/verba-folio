// Run with Playwright; no network access to Bilibili, even for a deliberate play.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createServer } = require("node:http");
const { chromium } = require(process.env.VERBA_PLAYWRIGHT || "playwright");
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".json": "application/json" };

(async () => {
  let requests = 0, playerRequests = 0, revision = 1;
  const server = createServer(async (req, res) => {
    const file = new URL(req.url, "http://localhost").pathname.slice(1) || "index.html";
    if (file === "video-guides.json") requests++;
    try {
      if (!/^[a-zA-Z0-9._-]+$/.test(file)) throw Error();
      let body = await fs.readFile(path.join(__dirname, "../web", file));
      if (file === "sw.js") body = body.toString().replace(/const SHELL_REVISION = "[^"]+";/, 'const SHELL_REVISION = "qa-release-' + revision + '";');
      res.writeHead(200, { "content-type": types[path.extname(file)] || "application/octet-stream" }).end(body);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  let browser;
  try {
    browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL,
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined });
    const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.setDefaultTimeout(6000);
    await page.route("https://**", route => {
      if (route.request().url().startsWith("https://player.bilibili.com/")) playerRequests++;
      return route.abort();
    });
    const base = "http://127.0.0.1:" + server.address().port + "/";
    await page.goto(base + "?page=workbench");
    const click = selector => page.locator(selector).first().click();
    const checkHidden = async () => {
      assert.equal(await page.locator(".video-guide, iframe, a[href*='bilibili.com']").count(), 0);
      assert.equal(await page.locator("[data-reading-structure], #mistake-bound").count(), 0);
      assert.equal(requests, 0);
      assert.equal(playerRequests, 0);
    };
    await page.locator(".question-box").first().waitFor();
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    await checkHidden();
    await click(".question-box [data-letter=A]");
    await page.locator(".question-box .video-guide").first().waitFor();
    assert.equal(requests, 0);
    await click("#timed-study");
    await checkHidden();
    await click("#mock-toggle");
    const originalQuestion = await page.locator(".question-box").first().elementHandle();
    await click(".question-box [data-letter=A]");
    assert.equal(await originalQuestion.evaluate(node => node.isConnected), true);
    assert.equal(await page.locator(".question-box .print-only").count(), 0);
    await checkHidden();
    await click(".nav-item[data-page=mistakes]");
    await checkHidden(); // paused mock, including old wrong answers
    await click(".nav-item[data-page=workbench]");
    await checkHidden();
    await click("#mock-submit");
    await page.locator("#mock-report .video-guide").waitFor();
    const passage = page.locator('[data-highlight-target="passage"]').first();
    const plain = await passage.textContent();
    assert.equal(await passage.locator('[class^="structure-"]').count(), 0);
    await click("[data-reading-structure]");
    assert.equal(await passage.textContent(), plain);
    assert.equal(await passage.locator('[class^="structure-"]').count(), await page.evaluate(
      text => VerbaHighlights.structureRanges(text).length, plain));
    await page.evaluate(() => {
      const source = "<img src=x onerror=alert(1)> Although that; (who)";
      const node = document.createElement("div");
      node.dataset.structure = "on";
      const start = source.indexOf("that");
      VerbaHighlights.render(node, source, [{ id: "one", start, end: start + 4, text: "that", color: "yellow" }]);
      if (node.textContent !== source || node.querySelector("img") || node.querySelector("mark")?.textContent !== "that" ||
          node.querySelector("mark span") || !node.querySelector(".structure-logic")) throw Error("unsafe or overlapping reading hint");
    });
    assert.equal(playerRequests, 0);
    await click(".question-box .video-guide summary");
    const panel = page.locator(".video-guide[open]").first();
    await panel.locator("a[href^='https://search.bilibili.com/']").waitFor();
    await page.waitForFunction(() => performance.getEntriesByType("resource").some(e => e.name.endsWith("/video-guides.json")));
    assert.equal(requests, 1);
    await page.waitForFunction(async () => Boolean(await caches.match("./video-guides.json")));
    await page.context().setOffline(true);
    try {
      assert.equal(await page.evaluate(async () => (await (await fetch("./video-guides.json")).json()).version), 1);
      await panel.getByText("去 B 站搜索").click();
      await panel.locator("small[role=status]").filter({hasText:"联网后"}).waitFor();
      assert.equal(page.context().pages().length, 1);
    } finally { await page.context().setOffline(false); }
    await panel.getByText("管理绑定").click();
    await panel.locator("input").fill("https://m.bilibili.com/video/BV0000000009/?p=3&t=1m5s");
    await panel.getByText("保存绑定").click();
    const external = panel.getByText("在 B 站打开");
    assert.match(await external.getAttribute("href"), /BV0000000009\/\?p=3&t=65$/);
    await page.context().setOffline(true);
    try {
      await external.click();
      await panel.getByText("播放讲解").click();
      await panel.locator("small[role=status]").filter({hasText:"仍可在本机编辑"}).waitFor();
      assert.equal(page.context().pages().length, 1);
    } finally { await page.context().setOffline(false); }
    assert.equal(await page.locator("iframe").count(), 0);
    assert.equal(playerRequests, 0);
    await panel.getByText("播放讲解").click();
    assert.match(await panel.locator("iframe").getAttribute("src"), /^https:\/\/player\.bilibili\.com\/player\.html\?bvid=BV0000000009&page=3&t=65&autoplay=0$/);
    await click("#timed-study");
    assert.equal(await page.locator(".video-guide, iframe, a[href*='bilibili.com']").count(), 0);
    await click("#free-study");
    await click(".nav-item[data-page=mistakes]");
    await click("#mistake-bound");
    assert.equal(await page.locator("#mistake-results article").count(), 1);
    await click("#mistake-results .video-guide summary");
    await panel.getByText("管理绑定").click();
    await panel.getByText("删除绑定").click();
    const saved = await page.evaluate(() => JSON.parse(localStorage.verba_folio_web_state_v1).webRecords.videoLinks);
    assert.equal(saved[0].deleted, true);
    await click("#mistake-bound");
    await click("#mistake-bound");
    assert.equal(await page.locator("#mistake-results article").count(), 0);
    await click("#mistake-bound");
    await click("[data-mistakes-tab=drill]");
    await page.getByText("开始小测", { exact: true }).click();
    await click("[data-choice]");
    assert.equal(await page.locator(".video-guide, iframe, a[href*='bilibili.com']").count(), 0);
    await click("#drill-submit");
    await page.locator(".explain-box .video-guide").waitFor();
    // Exercise the real mounted panel with a synthetic player, never ask for microphone permission.
    await page.evaluate(() => {
      const panel = VerbaListening.createListeningPanel({ paper_key: "fixture", transcript: "" }, String, () => {});
      document.body.append(panel.panel);
      const audio = panel.panel.querySelector("audio");
      let playing = false, position = 3;
      Object.defineProperties(audio, {
        duration: { value: 40 }, readyState: { value: 2 }, paused: { get: () => !playing },
        currentTime: { get: () => position, set: t => { position = t; } },
        play: { value: async () => { playing = true; } }, pause: { value: () => { playing = false; } },
      });
      audio.dispatchEvent(new Event("loadedmetadata"));
      const key = (key, target = document.body) => target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      key("["); key("."); key("]"); key("r");
      if (position !== 3 || !playing) throw Error("AB replay failed");
      key(" "); key("."); key(",");
      if (position !== 3 || playing) throw Error("toggle/seek failed");
      const draft = document.createElement("textarea");
      document.body.append(draft);
      draft.focus();
      key(".", draft);
      if (position !== 3) throw Error("hotkey captured draft typing");
      panel.dispose();
      panel.panel.remove();
      draft.remove();
    });
    // A staged worker waits while another tab has an unfinished paper, draft and Pomodoro.
    const tabs = page.context();
    await page.goto(base + "?page=workbench");
    await click("#timed-study");
    await click("#mock-toggle");
    await click(".question-box [data-letter=A]");
    const studio = await tabs.newPage();
    studio.setDefaultTimeout(10000);
    studio.on("pageerror", e => errors.push(e.message));
    await studio.goto(base + "?page=studio");
    await studio.locator(".ws-list button").first().click();
    await studio.fill("#ws-editor", "A draft kept across an offline update.");
    await studio.locator("[data-focus]:visible").first().click();
    await studio.click("#focus-start");
    await studio.click("#focus-dialog form button");
    for (const tab of [page, studio]) await tab.evaluate(() => { window.qaIdentity = "keep"; });
    revision++;
    await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
    for (const tab of [page, studio]) {
      await tab.waitForFunction(async () => Boolean((await navigator.serviceWorker.getRegistration()).waiting));
      await tab.locator("#update-notice [data-refresh]").click();
      assert.equal(await tab.evaluate(() => window.qaIdentity), "keep");
    }
    assert.equal(await studio.inputValue("#ws-editor"), "A draft kept across an offline update.");
    assert.equal(await studio.locator("#focus-start").textContent(), "暂停");
    assert.equal(await page.locator(".option-btn.selected").count(), 1);
    assert.equal(await page.locator(".video-guide, [data-reading-structure]").count(), 0);
    await studio.waitForFunction(() => JSON.parse(localStorage.verba_folio_web_state_v1).webRecords.compositions.some(
      c => c.draft === "A draft kept across an offline update."));
    await studio.close();
    await page.close();
    await tabs.setOffline(true);
    const offline = await tabs.newPage();
    offline.setDefaultTimeout(8000);
    await offline.goto(base + "?page=studio");
    await offline.locator(".ws-list button").first().click();
    assert.equal(await offline.inputValue("#ws-editor"), "A draft kept across an offline update.");
    assert.ok(await offline.evaluate(() => JSON.parse(localStorage.verba_folio_web_state_v1).webRecords.videoLinks[0].deleted));
    assert.deepEqual(errors, []);
    console.log("Web: safe reading markup, bound filter, keyboard, waiting update, mock/draft/focus and offline reopen passed.");
    console.log("Web: practice, mock (active/paused/submitted), wrong review, binding, explicit play and teardown passed.");
  } finally { await browser?.close(); server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
