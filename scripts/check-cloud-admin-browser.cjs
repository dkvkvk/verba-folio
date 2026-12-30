// Disposable loopback admin service only. Screenshots never include a usable code.
const assert = require("node:assert/strict");
const { join } = require("node:path");
const { chromium } = require("playwright");
const { withCloud } = require("./cloud-fixture.cjs");

async function exercise({url, setup}) {
  const browser = await chromium.launch({ channel:process.env.PLAYWRIGHT_CHROMIUM_CHANNEL || undefined });
  try {
    const page = await browser.newPage({viewport:{width:1366, height:800}});
    const client = await page.context().newCDPSession(page);
    await client.send("WebAuthn.enable");
    await client.send("WebAuthn.addVirtualAuthenticator", {options:{
      protocol:"ctap2",transport:"internal",hasResidentKey:true,hasUserVerification:true,
      isUserVerified:true,automaticPresenceSimulation:true
    }});
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.setDefaultTimeout(9000);
    const capture = async name => {
      if (process.env.VERBA_ADMIN_PREVIEW) {
        await page.screenshot({path:join(process.env.VERBA_ADMIN_PREVIEW, name + ".png"), fullPage:true});
      }
    };
    await page.goto(url);
    await page.locator("#signIn").waitFor();
    await capture("login");
    await page.click("#signIn");
    await page.fill("#setup", setup);
    await page.click("#signIn");
    await page.waitForFunction(() => !document.getElementById("dashboard").hidden ||
      document.getElementById("loginMessage").textContent);
    assert.equal(await page.textContent("#loginMessage"), "");
    await page.locator("#dashboard").waitFor();
    assert.equal(await page.textContent("#total"),"2");
    assert.equal(await page.textContent("#pending"),"1");
    assert.equal(await page.textContent("#bytes"),"2KiB");
    await capture("desktop");
    for (const width of [1024, 768, 375, 320, 390]) {
      await page.setViewportSize({width,height:844});
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "overflow " + width);
    }
    await capture("mobile");
    await page.fill("#query","02");
    await page.waitForFunction(() => document.querySelectorAll("tbody tr").length === 1);
    assert.match(await page.textContent("tbody"),/演示账号_02/);
    await page.fill("#query","");
    await page.waitForFunction(() => document.querySelectorAll("tbody tr").length === 2);
    await page.click("#create");
    assert.equal(await page.inputValue("#lifetime"),"3600");
    await page.click("#confirm");
    await page.locator("#code").waitFor();
    const code = await page.inputValue("#code");
    assert.ok(/^invite-[a-zA-Z0-9_-]{43}$/.test(code));
    assert.ok(await page.evaluate(() => {
      const dialog = document.querySelector("dialog");
      return dialog.scrollWidth <= dialog.clientWidth && dialog.offsetWidth <= innerWidth;
    }));
    await page.click("#confirm");
    await page.waitForFunction(() => document.getElementById("confirm").textContent === "已复制" ||
      document.getElementById("feedback").textContent.includes("手动复制"));
    await page.click("#dismiss");
    await page.waitForFunction(() => document.getElementById("code").value === "");
    assert.equal(await page.textContent("#pending"),"2");
    assert.ok(!await page.evaluate(secret => [document.body.innerText, JSON.stringify(localStorage),
      JSON.stringify(sessionStorage),document.cookie].some(s => s.includes(secret)), code));
    await page.reload();
    await page.locator("#dashboard").waitFor();
    assert.equal(await page.textContent("#pending"),"2");
    assert.equal(await page.inputValue("#code"),"");
    await page.locator("#invites button").first().click();
    await page.click("#dismiss");
    assert.equal(await page.textContent("#pending"),"2");
    await page.locator("#invites button").first().click();
    await page.click("#confirm");
    await page.waitForFunction(() => document.getElementById("pending").textContent === "1");
    await page.click("#create");
    await page.selectOption("#lifetime","604800");
    await page.selectOption("#count","5");
    await page.click("#confirm");
    await page.locator("#code").waitFor();
    assert.equal(new Set((await page.inputValue("#code")).split("\n")).size,5);
    await page.click("#dismiss");
    await page.click("#logout");
    await page.waitForFunction(() => !document.querySelector("#login").hidden && !document.querySelector("#loginMessage").textContent);
    await page.reload();
    await page.locator("#signIn").waitFor();
    assert.equal(await page.textContent("#users"),"");
    await page.click("#signIn");
    await page.locator("#dashboard").waitFor();
    assert.equal(await page.textContent("#pending"),"6");
    assert.deepEqual(errors,[]);
    console.log("Admin UI passed: login, statistics, search, one-time disclosure, revoke, logout and 320–1366 px.");
  } finally { await browser.close(); }
}
withCloud([], exercise, {admin:true}).catch(e => {console.error(e); process.exitCode = 1;});
