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
      const page = await browser.newPage({ viewport:{width, height:phone ? 844 : 920},
        isMobile:phone, hasTouch:phone, colorScheme:"light" });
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
      await page.click(".folio-login");
      await page.locator("#vf-user").waitFor();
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
      await page.getByText("继续学习", {exact:true}).waitFor();
      await page.click(".folio-start");
      await page.locator(".today-header-top").waitFor();
      assert.equal(await page.locator("#sidebar [data-installer] span").textContent(), phone ? "下载安卓版" : "下载 Windows 版");
      if (phone) await page.click("#menu-toggle");
      await page.click(".brand-home");
      await page.getByText("继续学习", {exact:true}).waitFor();
      await page.locator(".folio-list a").first().click();
      await page.locator(".workbench-library, .workbench-header, #paper-picker").first().waitFor({state:"attached"});
      assert.equal(await page.locator(".nav-item.active").getAttribute("data-page"), "workbench");
      assert.deepEqual(errors, []);
      console.log(width,"OK",download.url());
      await page.close();
    }
  } finally { await browser?.close(); site.close(); }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
