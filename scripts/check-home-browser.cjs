// Focused cover, installation and study entry check. Never downloads a real installer.
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { serve } = require("./check-responsive-browser.cjs");
const { join } = require("node:path");

async function main() {
  const site = serve();
  await new Promise(done => site.listen(0, "127.0.0.1", done));
  const base = "http://127.0.0.1:" + site.address().port + "/";
  const repo = "dkvkvk/verba-folio";
  const prefix = "https://github.com/" + repo + "/releases/download/v9.8.7/";
  const files = ["VerbaFolio-9.8.7-android-arm64.apk", "CET-Practice-Setup-9.8.7-win-x64.exe"];
  let browser;
  try {
    browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL,
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
    for (const width of [390, 1440]) {
      const phone = width < 600;
      const userAgent = phone
        ? "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/130.0.0.0 Mobile Safari/537.36"
        : "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36";
      const page = await browser.newPage({ viewport:{width, height:phone ? 844 : 920},
        userAgent, isMobile:phone, hasTouch:phone, colorScheme:"light" });
      const errors = [];
      page.setDefaultTimeout(6500);
      page.on("pageerror", e => errors.push(e.message));
      await page.route("https://api.github.com/repos/" + repo + "/releases/latest", r => r.fulfill({
        json:{ tag_name:"v9.8.7", assets: files.map(name => ({name, state:"uploaded", browser_download_url:prefix + name})) }
      }));
      await page.route(prefix + "*", r => r.fulfill({
        headers:{"Content-Disposition":"attachment; filename=test.txt"}, body:"download fixture",
      }));
      await page.goto(base);
      const primary = page.locator(".folio-download");
      assert.equal(await primary.innerText(), phone ? "下载安卓版" : "下载 Windows 版");
      assert.equal(await page.evaluate(() => !!localStorage.getItem("verba_folio_web_state_v1") || !!window.VerbaSync), false);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.ok(await primary.evaluate(a => a.getBoundingClientRect().bottom <= innerHeight));
      await page.locator(".folio-fox").evaluate(img => img.decode());
      if (process.env.VERBA_SCREENSHOTS) await page.screenshot({path:join(process.env.VERBA_SCREENSHOTS,"home-"+width+".png"),fullPage:true});
      await page.click("#folio-theme");
      assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
      if (process.env.VERBA_SCREENSHOTS) await page.screenshot({path:join(process.env.VERBA_SCREENSHOTS,"night-"+width+".png"),animations:"disabled",fullPage:true});
      const [download] = await Promise.all([page.waitForEvent("download"),primary.click()]);
      assert.equal(download.url(), prefix + files[phone ? 0 : 1]);
      assert.equal(await page.locator("footer [data-installer]").getAttribute("href"), prefix + files[phone ? 1 : 0]);
      // Run cold starts in isolation so a warmed home service worker cannot mask the failure.
      const cold = await browser.newPage({ viewport: page.viewportSize(), serviceWorkers: "block", isMobile: phone });
      cold.setDefaultTimeout(6500);
      let release;
      const gate = new Promise(done => { release = done; });
      await cold.route("**/app.js", async route => {
        await gate;
        if (phone) await route.abort();
        else await route.continue();
      }, { times: 1 });
      try {
        await cold.goto(base + "?page=login", { waitUntil: "commit" });
        await cold.locator(".account-loading [role=status]").waitFor();
        assert.equal(await cold.locator("#quick-sync-btn").innerText(), "返回首页");
      } finally { release(); }
      if (phone) await cold.click(".account-loading button");
      await cold.locator("#vf-user").waitFor();
      assert.equal(await cold.locator(".account-loading").count(), 0);
      await cold.close();
      await page.click(".folio-login");
      await page.locator("#vf-user").waitFor();
      assert.equal(await page.locator(".account-loading").count(), 0);
      assert.ok(await page.locator("#sidebar").isHidden());
      assert.ok(await page.locator("#mobile-bottom-nav").isHidden());
      assert.ok(await page.locator("#folio-theme .folio-sun").isVisible());
      assert.ok(await page.locator("#folio-theme .folio-moon").isHidden());
      assert.ok(await page.locator("#vf-join").evaluate(b =>
        b.getBoundingClientRect().bottom <= innerHeight && document.documentElement.scrollWidth <= innerWidth));
      const illustration = await page.locator(".account-cover").boundingBox();
      const form = await page.locator(".account-paper").boundingBox();
      assert.ok(phone ? illustration.y + illustration.height <= form.y : illustration.x + illustration.width <= form.x);
      await page.click("#folio-theme");
      assert.ok(await page.locator("#folio-theme .folio-sun").isHidden());
      assert.ok(await page.locator("#folio-theme .folio-moon").isVisible());
      await page.getByRole("button", { name: "返回首页", exact: true }).click();
      await page.locator("#folio-home").waitFor();
      assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
      assert.equal(await page.locator(".folio-start span").textContent(), "进入学习");
      await page.click(".folio-start");
      await page.locator(".today-header-top").waitFor();
      assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
      assert.equal(await page.locator("#sidebar [data-installer] span").textContent(), phone ? "下载安卓版" : "下载 Windows 版");
      // Navigating from today to settings updates the URL and persists across reload.
      if (phone) await page.click('[data-mobile-page="settings"]');
      else await page.click('.nav-item[data-page="settings"]');
      await page.locator("#set-preset").waitFor();
      assert.match(page.url(), /\?page=settings$/);
      await page.reload();
      await page.locator("#set-preset").waitFor();
      assert.match(page.url(), /\?page=settings$/);
      // Returning home before any real study still shows 进入学习.
      if (phone) await page.click("#menu-toggle");
      await page.click(".brand-home");
      await page.locator("#folio-home").waitFor();
      assert.equal(await page.locator(".folio-start span").textContent(), "进入学习");
      await page.locator(".folio-list a").first().click();
      await page.locator(".workbench-library, .workbench-header, #paper-picker").first().waitFor({state:"attached"});
      assert.equal(await page.locator(".nav-item.active").getAttribute("data-page"), "workbench");
      // Answering a question counts as real study progress -> homepage switches to 继续学习.
      const lastQuestion = page.locator(".question-box").last();
      const uid = await lastQuestion.getAttribute("data-uid");
      await lastQuestion.locator(".option-btn").first().click();
      if (phone) await page.click("#menu-toggle");
      await page.click(".brand-home");
      await page.locator("#folio-home").waitFor();
      assert.equal(await page.locator(".folio-start span").textContent(), "继续学习");
      await page.click(".folio-start");
      await page.waitForFunction(id => document.activeElement?.dataset.uid === id, uid, {timeout:6500});
      await page.goto(base + "?page=today");
      await page.getByRole("button", {name:"继续答题", exact:true}).click();
      await page.waitForFunction(id => document.activeElement?.dataset.uid === id, uid, {timeout:6500});
      // A previous version or an imported archive may have answers but no local cursor.
      await page.evaluate(() => {
        const state = JSON.parse(localStorage.getItem("verba_folio_web_state_v1"));
        localStorage.setItem("verba-folio-position-v1:" + state.exam, "{bad");
      });
      await page.goto(base + "?page=resume");
      await page.waitForFunction(id => document.activeElement?.dataset.uid === id, uid, {timeout:6500});
      await page.goto(base + "?page=today");
      await page.evaluate(() => {
        const key = "verba_folio_web_state_v1", state = JSON.parse(localStorage.getItem(key));
        state.exam = state.exam === "cet4" ? "cet6" : "cet4";
        localStorage.setItem(key, JSON.stringify(state));
      });
      await page.reload();
      assert.equal(await page.getByRole("button", {name:"继续答题", exact:true}).count(), 0);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.deepEqual(errors, []);
      console.log(width,"OK",download.url());
      await page.close();
    }
    for (const [label, ua, mobile, expected] of [
      ["ios", "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Version/17.4 Mobile/15E148 Safari/604.1", true, "添加到主屏幕"],
      ["macos", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.4 Safari/605.1.15", false, "网页应用与安装包"],
      ["linux", "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36", false, "网页应用与安装包"],
    ]) {
      const page = await browser.newPage({ viewport: { width: mobile ? 390 : 1280, height: 844 },
        userAgent: ua, isMobile: mobile, hasTouch: mobile, colorScheme: "light" });
      await page.goto(base);
      assert.equal((await page.locator(".folio-download span").textContent()).trim(), expected, label);
      assert.equal(await page.locator(".folio-platform").isVisible(), true, label + " hint");
      await page.click(".folio-download");
      await page.locator(".platform-guide-dialog[open]").waitFor();
      await page.close();
    }
  } finally { await browser?.close(); site.close(); }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
