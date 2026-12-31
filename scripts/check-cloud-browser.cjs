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

async function profile(browser, site, width, sample, url) {
  const context = await browser.newContext({ viewport: { width, height: 747 }, colorScheme:"dark", isMobile:true, hasTouch:true });
  // Give this isolated build its loopback service without exposing a server picker.
  await context.route("**/verba-cloud.js*", async route => {
    const response = await route.fetch();
    const body = await response.text() + "\nwindow.VerbaCloud.defaultService = () => " + JSON.stringify(url) + ";";
    await route.fulfill({response,body});
  });
  await context.addInitScript(({ key, sample }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ onboardingVersion:99,
      starterVocabLoaded:true, starterPhonesVersion:1, webRecords:sample.web_records, snapshot:sample.snapshot }));
  }, {key, sample});
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.on("pageerror", e => errors.push(e.message));
  await page.goto(site.base + "?page=sync");
  await page.locator("#vf-user").waitFor();
  assert.equal(await page.locator("#cloud-mode").isVisible(),false);
  assert.equal(await page.locator("#vf-remember").isChecked(),true);
  return page;
}

async function view(page) {
  const audit = await page.evaluate(inspectView, "#vf-cloud");
  assert.ok(audit.overflow<=0 && !audit.localOverflow.length, JSON.stringify(audit.localOverflow));
  assert.deepEqual(audit.misses, []);
}
async function login(page, code, username = "互通测试_a", password = loginPassword) {
  if (code) await page.locator(code.startsWith("invite-") ? '[data-mode="register"]' : '[data-mode="reset"]').click();
  await page.locator("#vf-user").fill(username);
  await page.locator("#vf-password").fill(password);
  if (code) {
    await page.locator("#vf-again").fill(password);
    await page.locator("#vf-code").fill(code);
  }
  await view(page);
  await page.locator("#vf-join").click();
}
async function preview(page, create=false) {
  await page.locator("#vf-sync:enabled").waitFor();
  if (await page.locator("#vf-secret").isVisible()) await page.locator("#vf-secret").fill(secret);
  if (create) await page.locator("#vf-repeat").fill(secret);
  await page.locator("#vf-sync").click();
  const box = page.getByRole("dialog", { name:"Verba 云同步预览" });
  await box.waitFor().catch(async error => {
    console.error("Preview state",await page.locator("#vf-detail").textContent(),errors);
    throw error;
  });
  return box;
}
async function unlock(page) {
  await page.locator("#vf-secret").fill(secret);
  await page.getByRole("button", {name:"解锁", exact:true}).click();
}
async function pendingRecovery(page) {
  await page.locator("[data-options] summary").click();
  await page.locator("#vf-history").click();
  await page.getByText(/查看第 1 版/).click();
  const choose = page.getByRole("dialog", {name:"选择要找回的记录"});
  await choose.waitFor();
  return choose;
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
    if (url.pathname === "/v1/accounts/registration" && request.method() === "GET") {
      assert.equal(request.postData(), null);
      return route.fulfill({json:{email_required:true}});
    }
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
  await page.getByRole("heading", { name: "登录" }).waitFor();
  assert.ok(await page.locator("#vf-password").isVisible());
  assert.equal(await entry.innerText(), "返回");
  await entry.click();
  await page.locator(".today-header-top").waitFor();
  await page.locator('[data-mobile-page="settings"]').click();
  await page.locator("#settings-go-sync").click();
  await page.locator("#vf-user").waitFor();
  assert.ok(await page.locator("#mobile-bottom-nav").isVisible());
  assert.ok(await page.locator(".account-cover .folio-fox").isVisible());
  await page.setViewportSize({width:1280,height:800});
  assert.ok(await page.locator("#sidebar").isVisible());
  assert.ok((await page.locator(".account-cover").boundingBox()).x < (await page.locator(".account-paper").boundingBox()).x);
  await page.locator(".account-back").click();
  await page.locator("#settings-go-sync").waitFor();
  await page.locator('.nav-item[data-page="today"]').click();
  await page.locator(".today-account").click();
  await page.locator("#vf-user").waitFor();
  await page.setViewportSize({width:375,height:747});
  await page.goto(home + "/?page=login");
  await page.locator("#vf-user").waitFor();
  assert.equal(await page.locator("#vf-url,#vf-name,#vf-advanced,[data-mode=pair],#other-sync,#archive-overview").count(),0);
  assert.ok(await page.locator("#vf-code").isHidden());
  await page.locator("#vf-password").fill(loginPassword);
  await page.getByRole("button", {name:"显示登录密码", exact:true}).click();
  assert.equal(await page.locator("#vf-password").getAttribute("type"), "text");
  await page.getByRole("button", {name:"隐藏登录密码", exact:true}).click();
  assert.equal(await page.locator("#vf-password").getAttribute("type"), "password");
  assert.equal(await page.locator("#vf-password").inputValue(), loginPassword);
  for (const mode of ["register","reset","login"]) {
    await page.locator('[data-mode="' + mode + '"]').click();
    assert.equal(await page.locator("#vf-password").inputValue(),"");
    assert.equal(await page.locator("#vf-password").getAttribute("type"), "password");
    if (mode !== "login") {
      await page.locator("#vf-user").fill("account");
      await page.locator("#vf-password").fill("abc12");
      await page.locator("#vf-join").click();
      await page.getByText(/需要 6–128/).waitFor();
      await page.locator('[aria-controls="vf-password"]').click();
    }
    assert.equal(await page.locator("#vf-code").isVisible(),mode !== "login");
    assert.equal(await page.locator("#vf-email").isVisible(),mode === "register");
    assert.equal(await page.locator("#vf-pin").isVisible(),mode === "register");
    assert.equal(await page.locator("#vf-again").isVisible(),mode !== "login");
    if (mode !== "login") assert.equal(await page.locator('label[for="vf-code"]').textContent(),mode === "reset" ? "恢复码" : "邀请码");
    await view(page);
  }
  assert.deepEqual(calls,[]);
  await page.locator("#vf-remember").uncheck();
  await page.locator("#vf-user").fill("account");
  await page.locator("#vf-password").fill(loginPassword);
  await page.locator("#vf-password").press("Enter");
  await status(page,"本次临时登录");
  assert.equal(await entry.innerText(), "返回首页");
  assert.deepEqual(calls,[["/v1/accounts/login","POST","网页浏览器"]]);
  assert.equal(await page.locator("[data-device]").textContent(),"我的账号");
  assert.ok(await page.locator("#vf-sync").isVisible());
  assert.ok(await page.locator("#vf-delete").isHidden());
  await page.locator(".account-start").click();
  await page.locator(".today-header-top").waitFor();
  assert.equal(await entry.innerText(), "我的账号");
  await context.close();
}

async function accountSync(browser, plain, nested, url, invite) {
  const name = "轻松同步", page = await profile(browser,plain,375,archive,url);
  const capture = async (target, filename) => {
    if (process.env.VERBA_UI_PREVIEWS) await target.screenshot({
      path: require("node:path").join(process.env.VERBA_UI_PREVIEWS, filename), animations: "disabled"
    });
  };
  const writes = [], privateValues = [];
  page.on("response", async r => {
    if (r.url() === url + "/v1/archive/key" && r.status() === 200) privateValues.push((await r.json()).key);
  });
  page.on("request", req => {
    if (req.method() === "PUT") {
      assert.match(req.headers()["x-verba-key-id"], /^[a-f0-9]{64}$/);
      writes.push(req.postDataJSON());
    }
  });
  await page.goto(plain.base + "?page=login");
  await login(page,invite,name);
  const grant=page.getByRole("dialog",{name:"请单独保存恢复码"});
  const recovery=await grant.locator("dd").textContent();
  await grant.getByRole("button",{name:"已妥善保存"}).click();
  await status(page,"已同步");
  assert.equal(await page.locator("[data-device]").textContent(), name);
  assert.equal(await page.locator("#sync-badge").textContent(), "已同步");
  assert.equal(await page.locator("#vf-cloud").innerText().then(t=>/口令|待解锁|删除账号|档案 [a-f0-9]/.test(t)),false);
  assert.ok(await page.locator("#vf-sync").isHidden());
  assert.equal(await page.locator("dialog[open]").count(),0);
  await view(page);
  await capture(page, "account-phone.png");
  assert.equal(writes.length,1);
  await status(page,/已同步 · \d{1,2}:\d{2}/);
  assert.equal(writes[0].format,"verba-folio-encrypted-1");
  assert.equal(await page.locator("#vf-auto").isChecked(),true);
  await page.reload();
  await status(page,"已同步");
  assert.ok(await page.locator("#vf-secret").isHidden());
  assert.equal(await page.locator("#sync-badge").textContent(),"已同步");
  assert.equal(writes.length,1);
  const atRest=await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage]));
  assert.ok(privateValues.length>=2);
  for(const value of [...privateValues,loginPassword,recovery,invite]) assert.ok(!atRest.includes(value));
  // A real offline edit in a second tab must survive reconnect and a subsequent password reset.
  const peer = await page.context().newPage();
  await page.context().setOffline(true);
  await status(page,"离线，已存本机");
  await peer.goto(plain.base + "?page=today");
  await peer.evaluate(k => {
    const state = JSON.parse(localStorage.getItem(k));
    Object.assign(state.snapshot.vocabulary[0], {meaning:"离线复习", updated_at:200});
    localStorage.setItem(k,JSON.stringify(state));
  }, key);
  await peer.close();
  await page.bringToFront();
  assert.equal(writes.length,1);
  const resumed = page.waitForResponse(r => r.url() === url + "/v1/archive" && r.request().method() === "PUT");
  await page.context().setOffline(false);
  assert.equal((await resumed).status(),200);
  await status(page,"已同步");
  assert.equal(writes.length,2);
  const second=await profile(browser,nested,430,{...archive,snapshot:{...archive.snapshot,vocabulary:[]},web_records:{}},url);
  await login(second,recovery,name,"123456");
  await second.getByRole("dialog",{name:"请单独保存恢复码"}).getByText("已妥善保存",{exact:true}).click();
  await status(second,"已同步");
  assert.ok(await second.locator("#vf-secret").isHidden());
  assert.ok(await second.locator("#vf-sync").isHidden());
  assert.equal((await saved(second)).snapshot.vocabulary.length,1);
  assert.equal((await saved(second)).snapshot.vocabulary[0].meaning,"离线复习");
  await second.setViewportSize({width:1280,height:740});
  await view(second);
  const entry = await second.locator("#sidebar-account").boundingBox();
  assert.ok(entry && entry.y >= 0 && entry.y + entry.height <= 740);
  await capture(second,"account-desktop.png");
  await second.locator("#sidebar-account").click();
  await second.getByRole("heading",{name:"我的账号",exact:true}).waitFor();
  assert.ok(await second.locator("#vf-sync").isHidden());
  assert.equal(await second.locator("#vf-delete").isHidden(),true);
  await status(second,"已同步");
  await second.locator("[data-options] summary").click();
  await second.locator("#vf-history").click();
  await second.getByText(/查看第 1 版/).click();
  await second.getByRole("dialog",{name:"选择要找回的记录"}).getByRole("button",{name:/address/}).click();
  const downloaded = second.waitForEvent("download");
  await second.getByRole("button",{name:"备份并恢复"}).click();
  const copy = await downloaded;
  assert.ok(copy.suggestedFilename().startsWith("verba-before-account-"));
  await status(second,"已同步");
  assert.equal((await saved(second)).snapshot.vocabulary[0].meaning,"处理");
  await second.locator("#vf-auto").uncheck();
  await second.locator(".account-back").click();
  await second.locator('#nav-list [data-page="sync"]').click();
  const buffer = await require("node:fs/promises").readFile(await copy.path());
  assert.equal(JSON.parse(buffer).format,"verba-folio-encrypted-1");
  await second.locator("#import-json-input").setInputFiles({name:copy.suggestedFilename(),mimeType:"application/json",buffer});
  await second.getByRole("dialog",{name:"导入前变更预览"}).getByText("取消",{exact:true}).click();
  await copy.delete();
  assert.equal((await saved(second)).snapshot.vocabulary[0].meaning,"处理");
  await second.reload();
  await status(second,"已暂停同步");
  assert.equal(await second.locator("#vf-auto").isChecked(),false);
  await second.evaluate(k => {
    const state = JSON.parse(localStorage.getItem(k));
    state.cloud.autoSync = true;
    localStorage.setItem(k, JSON.stringify(state));
  }, key);
  await second.goto(nested.base + "?page=login");
  await status(second,"已暂停同步");
  assert.equal(await second.locator("#cloud-auto-sync").count(),0);
  await second.locator("[data-options] summary").click();
  await second.locator("#vf-auto").click();
  await second.getByRole("dialog",{name:"切换自动同步通道"}).getByText("取消",{exact:true}).click();
  assert.equal((await saved(second)).cloud.autoSync,true);
  await second.locator("#vf-auto").click();
  await second.getByRole("button",{name:"切换到 Verba"}).click();
  await second.waitForFunction(k => JSON.parse(localStorage.getItem(k)).cloud.autoSync === false, key);
  assert.ok(await second.locator("#vf-auto").isChecked());
  await second.context().close();
  await page.context().close();
}

async function exercise(plain, nested, {url,invites}) {
  const browser = await chromium.launch({channel:process.env.PLAYWRIGHT_CHROMIUM_CHANNEL});
  try {
    await directLogin(browser, plain);
    const one = await profile(browser,plain,375,archive,url);
    const two = await profile(browser,nested,430,{...archive,snapshot:{...archive.snapshot,vocabulary:[]},web_records:{}},url);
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
    // Exercise the upgrade path. Only the first browser starts against a pre-account-key service.
    const oldGrant = async route => {
      const res = await route.fetch();
      const data = await res.json();
      delete data.sync_mode;
      await route.fulfill({response:res,json:data});
    };
    await one.route("**/v1/accounts/register",oldGrant);
    await one.route("**/v1/session/browser",oldGrant);
    await login(one,invites[0]);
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
    await login(two);
    await status(two,"原同步口令");
    assert.ok(await two.locator("#vf-repeat").isHidden());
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
    await unlock(two);
    await status(two,"本机存储已满");
    assert.equal((await saved(two)).snapshot.vocabulary.length,0);
    assert.equal(writes.length,1);
    await unlock(two);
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
      Object.assign(data.snapshot.vocabulary[0], {meaning:"修改释义", updated_at:100});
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
    await one.evaluate(() => window.dispatchEvent(new Event("focus")));
    await status(one,"无需重复上传");
    assert.equal((await saved(one)).snapshot.vocabulary.length,2);
    assert.equal(writes.length,2);
    await one.locator("[data-options] summary").click();
    await one.locator("#vf-history").click();
    await one.getByText(/查看第 1 版/).waitFor();
    for (const p of [one,two]) {
      const atRest=await p.evaluate(async()=>JSON.stringify([localStorage,sessionStorage,
        await Promise.all((await caches.keys()).map(async k=>(await (await caches.open(k)).keys()).map(r=>r.url)))]));
      assert.ok(requestSecret);
      for (const privateValue of [secret,loginPassword,invites[0],recovery,requestSecret.slice(7),url+"/v1/"])
        assert.ok(!atRest.includes(privateValue),"credential or API content persisted");
    }
    await two.locator("#vf-leave").click();
    await status(two,"已退出");
    // Both tabs start logged out. A later login to the same origin can replace the cookie.
    const otherTab = await two.context().newPage();
    otherTab.on("pageerror", e => errors.push(e.message));
    await otherTab.goto(nested.base + "?page=sync");
    await otherTab.locator("#vf-user").waitFor();
    await login(two);
    await status(two,"原同步口令");
    await unlock(two);
    await status(two,"无需重复上传");
    const cookies = await two.context().cookies(url);
    assert.ok(cookies.some(c=>c.name.startsWith("verba-local-") && c.httpOnly && c.sameSite==="Strict"));
    const firstAccount = await two.locator("[data-device]").textContent();
    const stale = await pendingRecovery(two);
    await login(otherTab,invites[1],"互通测试_b");
    await otherTab.getByRole("dialog",{name:"请单独保存恢复码"}).getByText("已妥善保存",{exact:true}).click();
    await status(otherTab,"本机记录属于另一账号");
    await status(two,"另一标签页已更换登录");
    assert.ok(await stale.isHidden());
    assert.ok(await two.locator("#vf-sync").isHidden());
    assert.equal(await two.locator("#vf-auto").isChecked(),false);
    const nextAccount = await otherTab.locator("[data-device]").textContent();
    assert.notEqual(firstAccount, nextAccount);
    await two.reload();
    await status(two,"本机记录属于另一账号");
    assert.equal(await two.locator("[data-device]").textContent(),nextAccount);
    assert.equal(await two.locator("#vf-complete").count(),0);
    assert.ok(await two.locator("#vf-sync").isHidden());
    assert.equal(await two.locator("#vf-auto").isChecked(),false);
    assert.equal(await two.locator("#vf-secret").inputValue(),"");
    await two.locator("#vf-leave").click();
    await status(two,"已退出");
    await status(otherTab,"另一标签页已退出");
    assert.ok(await otherTab.locator("#vf-sync").isHidden());
    // Temporary sign-ins clear the cookie/origin preference yet must still isolate tabs on account change or logout.
    await two.locator("#vf-remember").uncheck();
    await login(two);
    await status(two,"本次临时登录");
    assert.equal((await two.context().cookies(url)).some(c=>c.name.startsWith("verba-local-")),false);
    await unlock(two);
    await status(two,"无需重复上传");
    assert.equal(await two.locator("#vf-auto").isChecked(),true);
    const tempStale=await pendingRecovery(two);
    await otherTab.locator("#vf-remember").uncheck();
    await login(otherTab,undefined,"互通测试_b");
    await status(otherTab,"本机记录属于另一账号");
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
    await two.locator("#vf-user").waitFor();
    const changed = require("node:crypto").randomUUID();
    await login(two,recovery,"互通测试_a",changed);
    await two.getByRole("dialog",{name:"请单独保存恢复码"}).getByText("已妥善保存",{exact:true}).click();
    await status(two,"原同步口令");
    await two.locator("[data-options] summary").click();
    const local = await saved(two);
    await two.locator("#vf-delete").click();
    await two.locator("#vf-current").fill(loginPassword);
    await two.locator("#vf-cancel").click();
    assert.equal(await two.locator("#vf-current").inputValue(),"");
    await two.locator("#vf-delete").click();
    await two.locator("#vf-current").fill(loginPassword);
    await two.locator("[data-delete] button[type=submit]").click();
    await status(two,"当前密码不正确");
    await two.locator("#vf-current").fill(changed);
    await two.locator("[data-delete] button[type=submit]").click();
    await status(two,"账号已删除");
    assert.equal((await two.context().cookies(url)).some(c=>c.name.startsWith("verba-local-")),false);
    assert.ok(await two.locator("#vf-sync").isHidden());
    assert.deepEqual((await saved(two)).snapshot,local.snapshot);
    assert.equal(writes.length,2);
    await accountSync(browser, plain, nested, url, invites[2]);
    assert.deepEqual(errors,[]);
    console.log("Cloud UI: account and legacy modes, remembered sync, sign-in, registration, password reset, deletion, mobile previews, quota rollback, offline reconnect, tab isolation and sidebar passed");
  } finally { await browser.close(); }
}
async function emailSignup(plain, {url, invites, inbox}) {
  const browser = await chromium.launch({channel:process.env.PLAYWRIGHT_CHROMIUM_CHANNEL || undefined});
  try {
    const page = await profile(browser, plain, 375, archive, url);
    const email = "example-registration+mobile@example.org";
    await page.locator('[data-mode="register"]').click();
    await page.fill("#vf-user", "邮箱测试");
    await page.fill("#vf-password", loginPassword);
    await page.fill("#vf-again", loginPassword);
    await page.fill("#vf-code", invites[0]);
    await page.fill("#vf-email", email);
    const mail = inbox();
    await page.click("#vf-send");
    await page.locator("#vf-sent").filter({hasText:"验证码已发送"}).waitFor();
    const received = await mail;
    assert.equal(received.email, email);
    assert.ok(await page.locator("#vf-send").isDisabled());
    await view(page);
    await page.fill("#vf-pin", received.pin);
    await page.click("#vf-join");
    await page.getByRole("dialog",{name:"请单独保存恢复码"}).getByText("已妥善保存",{exact:true}).click();
    await status(page,"已同步");
    const other = await profile(browser, plain, 390, archive, url);
    await login(other, undefined, email);
    await status(other,"已同步");
    assert.match(await other.locator("[data-device]").innerText(), /邮箱测试/);
    assert.ok(!(await page.evaluate(() => JSON.stringify(localStorage))).includes(email));
    await other.locator("[data-options] summary").click();
    await other.click("#vf-devices");
    const devices = other.locator(".vf-login-device");
    await devices.nth(1).waitFor();
    assert.match(await devices.first().innerText(), /当前设备/);
    assert.equal(await devices.locator("button").count(), 1);
    await view(other);
    await devices.locator("button").click();
    await other.getByRole("dialog").getByText("取消", {exact:true}).click();
    assert.equal(await devices.count(), 2);
    await devices.locator("button").click();
    await other.getByRole("button", {name:"退出该设备"}).click();
    await other.locator("[data-list]").filter({hasText:"已退出"}).waitFor();
    await other.click("#vf-devices");
    await devices.first().waitFor();
    assert.equal(await devices.count(), 1);
    const before = (await saved(page)).snapshot;
    await page.bringToFront();
    if (await page.isVisible("[data-options] summary")) {
      await page.locator("[data-options] summary").click();
      await page.click("#vf-devices");
    }
    await page.locator("#vf-user").waitFor();
    assert.deepEqual((await saved(page)).snapshot, before);
    assert.equal(await page.evaluate(() => localStorage.getItem("vf-remembered-service") || ""), "");
    assert.deepEqual(errors, []);
    console.log("Cloud UI: invite + email verification and email login passed on a disposable server.");
  } finally { await browser.close(); }
}
(async()=>{
  const plain=await site("/"), nested=await site("/verba-folio/");
  try {
    await withCloud([plain.origin], cfg=>emailSignup(plain,cfg), {mail:true});
    await withCloud([plain.origin,nested.origin], cfg=>exercise(plain,nested,cfg));
  }
  finally {plain.server.close();nested.server.close();}
})().catch(e=>{ console.error(e); process.exitCode=1; });
