/* Chromium test of real waiting-worker/cache isolation, not merely a stubbed event. */
const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const { createServer } = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");
const web = path.join(__dirname,"../web");
const mime = {".js":"text/javascript",".json":"application/json",".html":"text/html",".css":"text/css",".png":"image/png",".webmanifest":"application/manifest+json"};
let version = 1;
const server = createServer(async (req,res)=>{
  try {
    const file = new URL(req.url,"http://127.0.0.1").pathname.slice(1) || "index.html";
    if (!/^[a-zA-Z0-9._/-]+$/.test(file) || file.split("/").includes("..")) throw Error("path");
    let bytes = await readFile(path.join(web,file));
    if(file === "sw.js") bytes = Buffer.from(bytes.toString().replace(/^const SHELL_REVISION = .*$/m,'const SHELL_REVISION = "qa-shell-'+version+'";'));
    if(file === "styles-tokens.css") bytes = Buffer.concat([bytes,Buffer.from("\n/* QA asset " + version + " */\n")]);
    res.writeHead(200,{"Content-Type": mime[path.extname(file)] || "application/octet-stream","Cache-Control":"no-store"}).end(bytes);
  } catch { res.writeHead(404).end(); }
});
(async ()=>{
  await new Promise(resolve => server.listen(0,"127.0.0.1",resolve));
  const browser = await chromium.launch({channel:process.env.PLAYWRIGHT_CHROMIUM_CHANNEL,
    executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE});
  try {
    const c=await browser.newContext();
    const page=await c.newPage(), base="http://127.0.0.1:"+server.address().port+"/";
    // Exercise update protection with two active workspaces, not the public cover.
    await c.addInitScript(()=>{
      const k="verba_folio_web_state_v1";
      if(!localStorage.getItem(k)) localStorage.setItem(k,JSON.stringify({onboardingVersion:99,page:"today"}));
    });
    await c.route("https://**",r=>r.abort());
    await page.goto(base + "?page=today");
    await page.waitForFunction(()=>navigator.serviceWorker.controller!==null);
    const asset=()=>page.evaluate(()=>fetch("./styles-tokens.css").then(r=>r.text()));
    assert.match(await asset(),/QA asset 1/);
    const peer=await c.newPage();
    await peer.goto(base + "?page=today");
    await peer.waitForFunction(()=>navigator.serviceWorker.controller!==null);
    await page.evaluate(()=>{window.testNavigationMarker="stay";});
    version=2;
    await page.evaluate(async ()=>{ const r=await navigator.serviceWorker.getRegistration(); await r.update(); });
    await page.waitForFunction(async()=>!!(await navigator.serviceWorker.getRegistration()).waiting);
    await page.locator("#update-notice").waitFor({state:"visible"});
    assert.match(await asset(),/QA asset 1/);
    assert.equal(await page.evaluate(()=>window.testNavigationMarker),"stay");
    const press=()=>page.locator("#update-notice [data-refresh]").evaluate(x=>x.click());
    await press();
    await page.waitForFunction(()=>document.querySelector("#update-notice").textContent.includes("其他研习标签页"),undefined,{timeout:12000});
    assert.match(await asset(),/QA asset 1/);
    assert.equal(await page.evaluate(()=>window.testNavigationMarker),"stay");
    await peer.close();
    const reload=page.waitForEvent("load");
    await press();
    await reload;
    await page.waitForFunction(()=>navigator.serviceWorker.controller!==null);
    assert.match(await asset(),/QA asset 2/);
    assert.equal(await page.evaluate(()=>window.testNavigationMarker),undefined);
    const keys=await page.evaluate(()=>caches.keys());
    assert.ok(keys.some(x=>x.endsWith(":qa-shell-2")));
    assert.ok(keys.every(x=>!x.endsWith(":qa-shell-1")));
    console.log("Real PWA upgrade: old shell isolated during waiting, busy peer protected, one explicit reload activated the new cache.");
  } finally { await browser.close(); server.close(); }
})().catch(err=>{console.error(err);server.close();process.exitCode=1;});
