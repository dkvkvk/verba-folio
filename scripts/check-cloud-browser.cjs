// Real TLS-independent loopback origins, isolated browser profiles and a disposable SQLite service.
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { serve, inspectView } = require("./check-responsive-browser.cjs");
const { withCloud } = require("./cloud-fixture.cjs");
const archive = require("./fixtures/v42-archive.json");
const key = "verba_folio_web_state_v1";
const secret = "local-only-v5-passphrase";
const loginPassword = require("node:crypto").randomUUID();
const errors = [];

async function site(prefix) {
  const server = serve();
  const handler = server.listeners("request")[0];
  server.removeListener("request", handler);
  server.on("request", (req, res) => {
    if (!req.url.startsWith(prefix)) return res.writeHead(404).end();
    req.url = "/" + req.url.slice(prefix.length);
    return handler(req, res);
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const origin = "http://127.0.0.1:" + server.address().port;
  return { server, origin, base: origin + prefix };
}

async function profile(browser, site, width, sample) {
  const context = await browser.newContext({ viewport: { width, height: 747 }, colorScheme:"dark", isMobile:true, hasTouch:true });
  await context.addInitScript(({ key, sample }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ onboardingVersion:99,
      starterVocabLoaded:true, starterPhonesVersion:1, webRecords:sample.web_records, snapshot:sample.snapshot }));
  }, {key, sample});
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.on("pageerror", e => errors.push(e.message));
  await page.goto(site.base + "?page=sync");
  await page.locator("#vf-url").waitFor();
  assert.equal(await page.locator("#cloud-mode").isVisible(),false);
  assert.equal(await page.locator("#vf-remember").isChecked(),true);
  return page;
}

async function view(page) {
  const audit = await page.evaluate(inspectView, "#vf-cloud");
  assert.ok(audit.overflow<=0 && !audit.localOverflow.length, JSON.stringify(audit.localOverflow));
  assert.deepEqual(audit.misses, []);
}
async function login(page, url, name, code, username = "互通测试_a") {
  if (!await page.locator("#vf-url").isVisible()) await page.locator("#vf-advanced summary").click();
  await page.locator("#vf-url").fill(url);
  await page.locator("#vf-name").fill(name);
  await page.locator("#vf-advanced summary").click();
  assert.ok((await page.locator("[data-target]").textContent()).includes(new URL(url).origin));
  const register = code?.startsWith("invite-");
  const mode = register ? "register" : code ? "pair" : "login";
  await page.locator('[data-mode="' + mode + '"]').click();
  if (register || !code) {
    await page.locator("#vf-user").fill(username);
    await page.locator("#vf-password").fill(loginPassword);
    if (register) await page.locator("#vf-again").fill(loginPassword);
  }
  if (code) await page.locator("#vf-code").fill(code);
  await view(page);
  await page.locator("#vf-join").click();
}
async function preview(page, create=false) {
  await page.locator("#vf-secret").fill(secret);
  if (create) await page.locator("#vf-repeat").fill(secret);
  await page.locator("#vf-sync").click();
  const box = page.getByRole("dialog", { name:"Verba 云同步预览" });
  await box.waitFor();
  return box;
}
const status = async (page, text) => page.locator("#vf-detail").filter({hasText:text}).waitFor();
const saved = async page => page.evaluate(k=>JSON.parse(localStorage.getItem(k)),key);

// Route the whole official origin to local fixtures. No credentials or assets go to the public site.
async function directLogin(browser, plain) {
  const home = "https://red2blue.xyz";
  const context = await browser.newContext({ viewport:{width:375,height:747}, isMobile:true, hasTouch:true, serviceWorkers:"block" });
  const calls = [];
  await context.route("**/*", async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== home) return route.abort();
    if (url.pathname.startsWith("/v1/")) {
      calls.push([url.pathname, request.method(), request.postDataJSON()?.name]);
      return route.fulfill({json:{ access:"a".repeat(43), refresh:"b".repeat(43), device:"c".repeat(32),
        archive:"d".repeat(32), expires_in:900 }});
    }
    const response = await route.fetch({url:plain.origin + url.pathname + url.search});
    return route.fulfill({response});
  });
  await context.addInitScript(k => localStorage.setItem(k, JSON.stringify({ onboardingVersion:99, starterVocabLoaded:true })), key);
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.on("pageerror", e => errors.push(e.message));
  await page.goto(home + "/?page=today");
  const entry = page.locator("#quick-sync-btn");
  assert.equal(await entry.innerText(), "登录");
  await entry.click();
  await page.getByRole("heading", { name: "登录与注册" }).waitFor();
  assert.ok(await page.locator("#vf-password").isVisible());
  assert.equal(await entry.innerText(), "返回");
  await entry.click();
  await page.locator(".today-header-top").waitFor();
  await page.locator('[data-mobile-page="settings"]').click();
  await page.locator("#settings-go-sync").click();
  await page.locator("#vf-user").waitFor();
  await page.setViewportSize({width:1280,height:800});
  await page.locator('.nav-item[data-page="today"]').click();
  await page.locator(".today-account").click();
  await page.locator("#vf-user").waitFor();
  await page.setViewportSize({width:375,height:747});
  await page.goto(home + "/?page=login");
  await page.locator("#vf-user").waitFor();
  assert.equal(await page.locator("#vf-url").inputValue(), home);
  for (const selector of ["#vf-url","#vf-name","#vf-code","#vf-again","[data-target]","#cloud-mode","#cloud-profile-hint"]) {
    assert.ok(await page.locator(selector).isHidden(), selector);
  }
  for (const mode of ["login","register","pair","login"]) {
    await page.locator('[data-mode="' + mode + '"]').click();
    assert.ok(await page.locator("#vf-url").isHidden());
    assert.equal(await page.locator("#vf-code").isVisible(),mode !== "login");
    assert.equal(await page.locator("#vf-again").isVisible(),mode === "register");
    await view(page);
  }
  await page.locator("#vf-password").fill(loginPassword);
  await page.locator("#vf-advanced summary").click();
  await page.locator("#vf-url").fill("https://custom.example");
  assert.equal(await page.locator("#vf-password").inputValue(),"");
  await page.locator("#vf-advanced summary").click();
  assert.ok(await page.getByText("自定义服务 · https://custom.example").isVisible());
  await page.locator("#vf-advanced summary").click();
  await page.locator("#vf-reset").click();
  assert.ok(await page.locator("#vf-url").isHidden());
  assert.deepEqual(calls,[]);
  await page.locator("#vf-remember").uncheck();
  await page.locator("#vf-user").fill("account");
  await page.locator("#vf-password").fill(loginPassword);
  await page.locator("#vf-password").press("Enter");
  await status(page,"本次临时登录");
  assert.equal(await entry.innerText(), "返回");
  assert.deepEqual(calls,[["/v1/accounts/login","POST","网页浏览器"]]);
  assert.equal(await page.locator("[data-device]").textContent(),"已登录 · 档案 dddddddd");
  assert.ok(await page.locator("#vf-secret").isVisible());
  await entry.click();
  await page.locator(".today-header-top").waitFor();
  assert.equal(await entry.innerText(), "我的账号");
  await context.close();
}

async function exercise(plain, nested, {url,invites}) {
  const browser = await chromium.launch({channel:process.env.PLAYWRIGHT_CHROMIUM_CHANNEL});
  try {
    await directLogin(browser, plain);
    const one = await profile(browser,plain,375,archive);
    const two = await profile(browser,nested,430,{...archive,snapshot:{...archive.snapshot,vocabulary:[]},web_records:{}});
    const writes = [];
    let requestSecret = "";
    for (const p of [one,two]) p.context().on("request", req=>{
      if(!req.url().startsWith(url))return;
      if(req.postData()?.includes(secret)) errors.push("passphrase left browser");
      if(req.method()==="PUT"){
        writes.push(req.postDataJSON().format);
        requestSecret = req.headers().authorization;
      }
    });
    await view(one);
    await login(one,url,"浏览器 1",invites[0]);
    const grant=one.getByRole("dialog",{name:"请单独保存恢复码"});
    const recovery=await grant.locator("dd").textContent();
    await grant.getByRole("button",{name:"已妥善保存"}).click();
    const cancel=await preview(one,true);
    await cancel.getByText("取消",{exact:true}).click();
    await status(one,"已取消");
    assert.equal(writes.length,0);
    const first=await preview(one,true);
    for (const width of [375,390,430]) {
      await one.setViewportSize({width,height:635});
      const rect=await first.boundingBox();
      assert.ok(rect.width<=width && rect.height<=636);
      for (const label of ["取消","确认合并"]) {
        const button=first.getByRole("button",{name:label});
        await button.scrollIntoViewIfNeeded();
        const bounds=await button.boundingBox();
        assert.ok(bounds.x>=0 && bounds.x+bounds.width<=width+1 && bounds.y>=0 && bounds.y+bounds.height<=636);
      }
    }
    await first.getByText("确认合并",{exact:true}).click();
    await status(one,"已保存新的加密版本");
    assert.deepEqual(writes,["verba-folio-encrypted-1"]);
    await one.locator("#vf-pair").click();
    const pair=one.locator("#vf-cloud [data-list]").filter({hasText:"配对码"});
    const code=(await pair.textContent()).match(/[A-F0-9]{12}/)[0];
    await login(two,url,"手机 2",code);
    await status(two,"请在原设备");
    await one.locator("#vf-devices").click();
    await one.getByRole("button",{name:/批准配对 · 手机 2/}).click();
    await one.getByRole("dialog",{name:"批准新设备"}).getByText("批准",{exact:true}).click();
    await one.getByText(/已批准，请在新设备/).waitFor();
    await two.locator("#vf-complete").click();
    await status(two,"配对完成");
    await one.locator("#vf-devices").click();
    await one.getByText(/撤销 · 手机 2/).waitFor();
    await two.locator("#vf-secret").fill("wrong");
    await two.locator("#vf-sync").click();
    await status(two,"口令错误");
    assert.equal((await saved(two)).snapshot.vocabulary.length,0);
    // Reject just the merged state. A failed write must leave the next preview unchanged.
    await two.evaluate(k => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (name, value) {
        if (name === k && JSON.parse(value).snapshot.vocabulary.length) {
          Storage.prototype.setItem = set;
          throw new DOMException("full", "QuotaExceededError");
        }
        return set.call(this, name, value);
      };
    }, key);
    const rejected=await preview(two);
    await rejected.getByText("确认合并",{exact:true}).click();
    await status(two,"本机存储已满");
    assert.equal((await saved(two)).snapshot.vocabulary.length,0);
    assert.equal(writes.length,1);
    const second=await preview(two);
    assert.equal((await saved(two)).snapshot.vocabulary.length,0);
    await second.getByText("确认合并",{exact:true}).click();
    await status(two,"无需重复上传");
    assert.equal(writes.length,1);
    assert.equal((await saved(two)).snapshot.vocabulary.length,1);
    await view(two);
    assert.equal(await two.locator("#vf-auto").isChecked(),true);
    // Tab B commits a cookie rotation, but goes offline before Set-Cookie arrives.
    // Use Node fetch so that the browser cookie jar never sees the lost response.
    const dropped = await two.context().newPage();
    let lostId, recoveredId;
    await dropped.route(url + "/v1/session/browser", async route => {
      const req = route.request();
      if (req.method() !== "POST") return route.continue();
      const h = await req.allHeaders();
      lostId = h["idempotency-key"];
      assert.match(lostId, /^[0-9a-f]{32}$/);
      const response = await fetch(req.url(), { method:"POST", body:req.postData(),
        headers: { Origin:nested.origin, "X-Verba-Web":"1", "Idempotency-Key":lostId,
          Cookie:h.cookie, "Content-Type":"application/json" } });
      assert.equal(response.status, 200);
      await response.arrayBuffer();
      await route.abort("internetdisconnected");
    });
    await dropped.goto(nested.base + "?page=sync");
    await status(dropped, "暂时无法恢复登录");
    two.on("request", req => {
      if (req.url() === url + "/v1/session/browser" && req.method() === "POST") {
        recoveredId = req.headers()["idempotency-key"];
      }
    });
    await two.context().setOffline(true);
    await dropped.close();
    const peer=await two.context().newPage();
    // Another tab publishes local progress while this device cannot reach the service.
    await peer.goto(nested.base + "?page=today");
    await peer.evaluate(k=>{
      const data=JSON.parse(localStorage.getItem(k));
      data.snapshot.vocabulary.push({term:"offline",meaning:"断网保存",updated_at:100});
      localStorage.setItem(k,JSON.stringify(data));
    },key);
    await peer.close();
    await two.bringToFront();
    await two.context().setOffline(false);
    await status(two,"已保存新的加密版本");
    assert.ok(lostId && recoveredId === lostId, "the original tab must finish the interrupted refresh");
    assert.ok(await two.locator("#vf-auto").isChecked());
    assert.equal(await two.evaluate(() => Object.keys(localStorage).some(k=>k.startsWith("vf-pending-refresh:"))),false);
    assert.equal(writes.length,2);
    await one.bringToFront();
    const latest=await preview(one);
    await latest.getByText("确认合并",{exact:true}).click();
    await status(one,"无需重复上传");
    assert.equal((await saved(one)).snapshot.vocabulary.length,2);
    assert.equal(writes.length,2);
    await one.locator("#vf-history").click();
    await one.getByText(/查看第 1 版/).waitFor();
    for (const p of [one,two]) {
      const atRest=await p.evaluate(async()=>JSON.stringify([localStorage,sessionStorage,
        await Promise.all((await caches.keys()).map(async k=>(await (await caches.open(k)).keys()).map(r=>r.url)))]));
      assert.ok(requestSecret);
      for (const privateValue of [secret,loginPassword,invites[0],code,recovery,requestSecret.slice(7),url+"/v1/"])
        assert.ok(!atRest.includes(privateValue),"credential or API content persisted");
    }
    await two.locator("#vf-leave").click();
    await status(two,"已退出");
    // Both tabs start logged out. A later login to the same origin can replace the cookie.
    const otherTab = await two.context().newPage();
    otherTab.on("pageerror", e => errors.push(e.message));
    await otherTab.goto(nested.base + "?page=sync");
    await otherTab.locator("#vf-url").waitFor();
    await login(two,url,"第二次登录");
    await status(two,"输入口令");
    const loggedIn=await preview(two);
    await loggedIn.getByText("确认合并",{exact:true}).click();
    await status(two,"无需重复上传");
    const cookies = await two.context().cookies(url);
    assert.ok(cookies.some(c=>c.name.startsWith("verba-local-") && c.httpOnly && c.sameSite==="Strict"));
    const firstAccount = await two.locator("[data-device]").textContent();
    const stale = await preview(two);
    await login(otherTab,url,"另一个账号",invites[1],"互通测试_b");
    await otherTab.getByRole("dialog",{name:"请单独保存恢复码"}).getByText("已妥善保存",{exact:true}).click();
    await status(otherTab,"已保持登录");
    await status(two,"另一标签页已更换登录");
    assert.ok(await stale.isHidden());
    assert.ok(await two.locator("#vf-sync").isHidden());
    assert.equal(await two.locator("#vf-auto").isChecked(),false);
    const nextAccount = await otherTab.locator("[data-device]").textContent();
    assert.notEqual(firstAccount, nextAccount);
    await two.reload();
    await status(two,"登录已恢复");
    assert.equal(await two.locator("[data-device]").textContent(),nextAccount);
    assert.ok(await two.locator("#vf-complete").isHidden());
    assert.ok(await two.locator("#vf-sync").isVisible());
    assert.ok(await two.locator("#vf-auto").isDisabled());
    assert.equal(await two.locator("#vf-secret").inputValue(),"");
    await two.locator("#vf-leave").click();
    await status(two,"已退出");
    await status(otherTab,"另一标签页已退出");
    assert.ok(await otherTab.locator("#vf-sync").isHidden());
    // Temporary sign-ins clear the cookie/origin preference yet must still isolate tabs on account change or logout.
    await two.locator("#vf-remember").uncheck();
    await login(two,url,"公用临时 A");
    await status(two,"本次临时登录");
    assert.equal((await two.context().cookies(url)).some(c=>c.name.startsWith("verba-local-")),false);
    const tempLogin=await preview(two);
    await tempLogin.getByText("确认合并",{exact:true}).click();
    await status(two,"无需重复上传");
    assert.equal(await two.locator("#vf-auto").isChecked(),true);
    const tempStale=await preview(two);
    await otherTab.locator("#vf-remember").uncheck();
    await login(otherTab,url,"公用临时 B",undefined,"互通测试_b");
    await status(otherTab,"本次临时登录");
    await status(two,"另一标签页已更换登录");
    assert.ok(await tempStale.isHidden());
    assert.ok(await two.locator("#vf-sync").isHidden());
    assert.equal(await two.locator("#vf-auto").isChecked(),false);
    await otherTab.evaluate(k=>{
      const data=JSON.parse(localStorage.getItem(k));
      data.snapshot.vocabulary.push({term:"temp_tab_b_only",meaning:"仅新账号本机修改",updated_at:200});
      localStorage.setItem(k,JSON.stringify(data));
    },key);
    await two.bringToFront();
    await two.waitForTimeout(1300);
    assert.equal(writes.length,2);
    const tempAtRest=await two.evaluate(()=>localStorage.getItem("vf-remembered-service") || "");
    assert.ok(!tempAtRest.includes(url) && !tempAtRest.includes("127.0.0.1"),"temporary login must not persist service origin");
    await otherTab.locator("#vf-leave").click();
    await status(otherTab,"已退出");
    assert.equal(await two.evaluate(()=>localStorage.getItem("vf-remembered-service")),null);
    await otherTab.close();
    await two.reload();
    await two.locator("#vf-url").waitFor();
    assert.equal(await two.locator("#vf-url").inputValue(),"");
    assert.ok(await two.locator("#vf-sync").isHidden());
    assert.deepEqual(errors,[]);
    assert.equal(writes.length,2);
    console.log("Cloud UI: direct sign-in, advanced service settings, mobile previews, pairing, quota rollback, offline reconnect, locked reload, tab account change/logout and secret isolation passed");
  } finally { await browser.close(); }
}
(async()=>{
  const plain=await site("/"), nested=await site("/verba-folio/");
  try {await withCloud([plain.origin,nested.origin], cfg=>exercise(plain,nested,cfg));}
  finally {plain.server.close();nested.server.close();}
})().catch(e=>{ console.error(e); process.exitCode=1; });
