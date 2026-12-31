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
    await page.click("#mailTab");
    await page.locator('[data-provider="postmark"] .connect-mail').waitFor();
    assert.equal(await page.locator("#mailRows .connect-mail").count(), 6);
    assert.equal(await page.locator("#mailRows .edit-limit").count(), 12);
    assert.match(await page.textContent("#mailAcceptedSplit"), /验证码 0 · 外部应用 0/);
    assert.equal(await page.textContent("#mailFailed"), "2");
    assert.ok(await page.isHidden("#quotaWarnings"));
    await page.fill("#warningThreshold", "20");
    assert.match(await page.textContent("#quotaWarnings"), /Resend.*剩余 8/);
    await page.click("#quotaWarnings button");
    assert.equal(await page.inputValue("#mailDay"), "10");
    await page.click("#mailCancel");
    await page.click("#mailFailed");
    await page.locator("#activityRows li").first().waitFor();
    assert.equal(await page.inputValue("#activityOutcome"), "problems");
    assert.equal(await page.locator("#activityRows li").count(), 2);
    assert.match(await page.textContent("#activityRows"), /Resend测试邮件限流/);
    await page.selectOption("#activitySource", "code");
    await page.getByText("没有匹配的记录", {exact:true}).waitFor();
    await page.selectOption("#activityDays", "7");
    await page.selectOption("#activityProvider", "resend");
    await page.selectOption("#activitySource", "test");
    await page.locator("#activityRows li").first().waitFor();
    await page.click("#activityClose");
    assert.match(await page.locator('[data-provider="mailtrap"] .usage-split').first().textContent(), /验证码 0 · 应用 0/);
    // Paired mail clients: 2FA-style one-time pairing, rotate, manage, revoke and zero secret retention
    await page.click("#addClient");
    await page.fill("#clientName", "cloud-mail");
    await page.fill("#clientDay", "200");
    await page.fill("#clientMonth", "5000");
    await page.click("#clientCreateSubmit");
    await page.locator("#pairSecret").waitFor();
    const firstKey = await page.inputValue("#pairSecret");
    assert.match(firstKey, /^vfmail_[A-Za-z0-9_-]{30,}$/);
    assert.match(await page.inputValue("#pairEndpoint"), /\/v1\/internal\/mail-send$/);
    await page.click("#pairModeCurl");
    assert.match(await page.inputValue("#pairSnippet"), /X-Verba-Mail-Key/);
    await page.click("#clientPairDone");
    await page.locator("#clientPairDialog").waitFor({state:"hidden"});
    assert.equal(await page.inputValue("#pairSecret"), "");
    assert.ok(!await page.evaluate(secret => [document.body.innerText, JSON.stringify(localStorage),
      JSON.stringify(sessionStorage), document.cookie].some(s => s.includes(secret)), firstKey));
    assert.equal(await page.locator("#clientRows li").count(), 1);
    await page.click("#clientRows .manage-client");
    await page.fill("#editClientName", "cloud-mail-prod");
    await page.uncheck("#editClientEnable");
    await page.click("#clientEditSave");
    await page.locator("#clientEditDialog").waitFor({state:"hidden"});
    assert.match(await page.textContent("#clientRows"), /cloud-mail-prod/);
    assert.match(await page.textContent("#clientRows"), /已停用/);
    await page.click("#clientRows .rotate-client");
    await page.click("#clientConfirmOk");
    await page.locator("#pairSecret").waitFor();
    const secondKey = await page.inputValue("#pairSecret");
    assert.match(secondKey, /^vfmail_[A-Za-z0-9_-]{30,}$/);
    assert.notEqual(secondKey, firstKey);
    await page.click("#clientPairDone");
    await page.locator("#clientPairDialog").waitFor({state:"hidden"});
    const limits = page.locator('[data-provider="mailtrap"] .edit-limit');
    await limits.first().click();
    assert.equal(await page.evaluate(() => document.activeElement.id), "mailDay");
    assert.ok(await page.isDisabled("#mailEnable"));
    await page.fill("#mailDay", "350");
    await page.fill("#mailMonth", "200");
    await page.click("#mailSave");
    assert.match(await page.textContent("#mailLimitError"), /不能低于/);
    await page.fill("#mailMonth", "9000");
    assert.match(await page.textContent("#mailMonthUsage"), /剩余 9000/);
    await page.click("#mailSave");
    await page.locator("#mailDialog").waitFor({state:"hidden"});
    assert.equal(await limits.first().locator("strong").textContent(), "350");
    await page.click("#refresh");
    await page.waitForFunction(() => !document.querySelector("#mailNotice").textContent.includes("正在读取"));
    await limits.last().click();
    assert.equal(await page.evaluate(() => document.activeElement.id), "mailMonth");
    assert.equal(await page.inputValue("#mailMonth"), "9000");
    await page.click("#mailReset");
    assert.equal(await page.inputValue("#mailDay"), "20");
    assert.equal(await page.inputValue("#mailMonth"), "200");
    await page.click("#mailCancel");
    assert.equal(await limits.last().locator("strong").textContent(), "9000");
    assert.equal(await page.locator("#mailStage, #importMail, #connectionMethod").count(), 0);
    await page.click('[data-provider="resend"] .connect-mail');
    assert.equal(await page.textContent("#connectionKeyLabel"), "API Key");
    await page.click("#connectionCancel");
    for (const width of [1366, 820, 375, 320]) {
      await page.setViewportSize({width, height:740});
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.click("#viewActivity");
      await page.locator("#activityRows li").first().waitFor();
      assert.ok(await page.locator("#activityDialog").evaluate(d => d.scrollWidth <= d.clientWidth && d.offsetWidth <= innerWidth));
      await page.click("#activityClose");
      await page.click('[data-provider="mailtrap"] .manage-mail');
      assert.equal(await page.inputValue("#mailDay"), "350");
      await page.click("#mailReset");
      assert.ok(await page.evaluate(() => {
        const dialog = document.getElementById("mailDialog");
        return dialog.scrollWidth <= dialog.clientWidth && dialog.offsetWidth <= innerWidth;
      }), "limit editor width " + width);
      await page.click("#mailCancel");
      await page.click('[data-provider="mailjet"] .connect-mail');
      assert.ok(await page.locator("#connectionSecret").isVisible());
      assert.equal(await page.getAttribute("#connectionKey","type"),"password");
      assert.ok(await page.evaluate(() => {
        const dialog = document.getElementById("connectionDialog");
        return dialog.scrollWidth <= dialog.clientWidth && dialog.offsetWidth <= innerWidth;
      }));
      await page.click("#connectionCancel");
      await page.click("#clientRows .manage-client");
      assert.ok(await page.evaluate(() => {
        const dialog = document.getElementById("clientEditDialog");
        return dialog.scrollWidth <= dialog.clientWidth && dialog.offsetWidth <= innerWidth;
      }), "client edit width " + width);
      await page.click("#clientEditCancel");
    }
    await page.click("#clientRows .revoke-client");
    await page.click("#clientConfirmOk");
    await page.waitForFunction(() => document.querySelectorAll("#clientRows li").length === 0);
    await limits.first().click();
    await page.click("#mailReset");
    await page.click("#mailSave");
    await page.locator("#mailDialog").waitFor({state:"hidden"});
    assert.equal(await limits.first().locator("strong").textContent(), "20");
    await page.click('[data-provider="postmark"] .mail-buttons button:last-child');
    await page.click("#testConnect");
    assert.equal(await page.textContent("#connectionKeyLabel"),"Server API Token");
    assert.ok(await page.locator("#connectionSecret").isHidden());
    await page.click("#connectionCancel");
    await page.click("#accountTab");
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
    assert.equal(await page.inputValue("#warningThreshold"),"20");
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
    await page.click("#configure");
    const password = require("node:crypto").randomBytes(20).toString("hex");
    await page.fill("#newPassword", password);
    await page.fill("#repeatPassword", password);
    await page.click("#enableButton");
    await page.locator("#manual").waitFor();
    const secret = await page.textContent("#manual");
    assert.match(secret, /^[A-Z2-7]{32}$/);
    await page.waitForFunction(() => document.getElementById("qr").naturalWidth > 0);
    const otp = drift => require("node:child_process").execFileSync(
      process.env.VERBA_CLOUD_PYTHON || "python", ["-B", "-c",
        "import sys,time;from cloud_server.admin_factors import authenticator;sys.stdout.buffer.write(authenticator(sys.stdin.read()).generate(int(time.time())+int(sys.argv[1])))",
        String(drift)], {input:secret, windowsHide:true, encoding:"ascii", cwd:join(__dirname,"..")});
    await page.fill("#bindPin", otp(0));
    await page.click("#enableButton");
    await page.locator("#configure").waitFor({state:"hidden"});
    await page.waitForFunction(() => !document.getElementById("manual").textContent);
    await page.click("#logout");
    await page.waitForFunction(() => !document.querySelector("#login").hidden && !document.querySelector("#loginMessage").textContent);
    await page.setViewportSize({width:1366,height:800});
    await capture("password");
    await page.fill("#password", password);
    await page.click("#nextStep");
    await page.locator("#pin").waitFor();
    await page.setViewportSize({width:375,height:740});
    await capture("authenticator");
    assert.equal(await page.inputValue("#password"),"");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.fill("#pin", otp(30));
    await page.locator("#pin").press("Enter");
    await page.locator("#dashboard").waitFor();
    assert.ok(await page.locator("#configure").isHidden());
    assert.equal(await page.textContent("#pending"),"6");
    await page.setViewportSize({width:320, height:640});
    await page.click("#create");
    await page.selectOption("#lifetime","custom");
    await page.selectOption("#durationUnit","60");
    await page.fill("#duration","17");
    await page.selectOption("#count","custom");
    await page.fill("#customCount","101");
    await page.click("#confirm");
    assert.match(await page.textContent("#feedback"), /1–100/);
    await page.fill("#customCount","3");
    await page.fill("#inviteNote","春季班 <b>六级</b>");
    assert.ok(await page.locator("#modal").evaluate(d => d.scrollWidth <= d.clientWidth && d.offsetWidth <= innerWidth));
    await page.click("#confirm");
    await page.locator("#code").waitFor();
    assert.equal((await page.inputValue("#code")).split("\n").length, 3);
    await page.click("#dismiss");
    await page.fill("#inviteSearch","春季班");
    assert.equal(await page.locator("#invites li:visible").count(), 3);
    assert.equal(await page.locator("#invites b").count(), 0);
    assert.equal(await page.locator("#invites strong").first().textContent(),"春季班 <b>六级</b>");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(errors,[]);
    console.log("Admin UI passed: passkey, QR + TOTP, password, statistics, search, invite/revoke, logout and 320–1366 px.");
  } finally { await browser.close(); }
}
withCloud([], exercise, {admin:true}).catch(e => {console.error(e); process.exitCode = 1;});
