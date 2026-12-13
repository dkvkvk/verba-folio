// Run with Playwright; no network access to Bilibili, even for a deliberate play.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createServer } = require("node:http");
const { chromium } = require(process.env.VERBA_PLAYWRIGHT || "playwright");
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".json": "application/json" };

(async () => {
  let requests = 0, playerRequests = 0;
  const server = createServer(async (req, res) => {
    const file = new URL(req.url, "http://localhost").pathname.slice(1) || "index.html";
    if (file === "video-guides.json") requests++;
    try {
      if (!/^[a-zA-Z0-9._-]+$/.test(file)) throw Error();
      const body = await fs.readFile(path.join(__dirname, "../web", file));
      res.writeHead(200, { "content-type": types[path.extname(file)] || "application/octet-stream" }).end(body);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  let browser;
  try {
    browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL,
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined });
    const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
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
    await click(".question-box [data-letter=A]");
    await checkHidden();
    await click(".nav-item[data-page=mistakes]");
    await checkHidden(); // paused mock, including old wrong answers
    await click(".nav-item[data-page=workbench]");
    await checkHidden();
    await click("#mock-submit");
    await page.locator("#mock-report .video-guide").waitFor();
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
    } finally { await page.context().setOffline(false); }
    await panel.getByText("管理绑定").click();
    await panel.locator("input").fill("https://m.bilibili.com/video/BV0000000009/?p=3&t=1m5s");
    await panel.getByText("保存绑定").click();
    const external = panel.getByText("在 B 站打开");
    assert.match(await external.getAttribute("href"), /BV0000000009\/\?p=3&t=65$/);
    assert.equal(await page.locator("iframe").count(), 0);
    assert.equal(playerRequests, 0);
    await panel.getByText("播放讲解").click();
    assert.match(await panel.locator("iframe").getAttribute("src"), /^https:\/\/player\.bilibili\.com\/player\.html\?bvid=BV0000000009&page=3&t=65&autoplay=0$/);
    await click("#timed-study");
    assert.equal(await page.locator(".video-guide, iframe, a[href*='bilibili.com']").count(), 0);
    await click("#free-study");
    await click(".nav-item[data-page=mistakes]");
    await click("#mistake-results .video-guide summary");
    await panel.getByText("管理绑定").click();
    await panel.getByText("删除绑定").click();
    const saved = await page.evaluate(() => JSON.parse(localStorage.verba_folio_web_state_v1).webRecords.videoLinks);
    assert.equal(saved[0].deleted, true);
    await click("[data-mistakes-tab=drill]");
    await page.getByText("开始小测", { exact: true }).click();
    await click("[data-choice]");
    assert.equal(await page.locator(".video-guide, iframe, a[href*='bilibili.com']").count(), 0);
    await click("#drill-submit");
    await page.locator(".explain-box .video-guide").waitFor();
    assert.deepEqual(errors, []);
    console.log("Web: practice, mock (active/paused/submitted), wrong review, binding, explicit play and teardown passed.");
  } finally { await browser?.close(); server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
