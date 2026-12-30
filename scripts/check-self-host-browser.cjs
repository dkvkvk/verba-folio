/* Exercise a real, unpacked release behind an isolated HTTPS Nginx, never a deployed URL. */
const assert = require("node:assert/strict");
const { execFileSync, spawn } = require("node:child_process");
const { createHash, X509Certificate } = require("node:crypto");
const fs = require("node:fs/promises");
const https = require("node:https");
const net = require("node:net");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { chromium } = require("playwright");

const nginx = process.env.NGINX_BIN || "nginx";
const openssl = process.env.OPENSSL_BIN || "openssl";
const prefix = "/verba-folio/";
const key = "verba_folio_web_state_v1";

async function freePort() {
  const server = net.createServer();
  await new Promise((ok, fail) => server.once("error", fail).listen(0, "127.0.0.1", ok));
  const port = server.address().port;
  await new Promise(ok => server.close(ok));
  return port;
}

function get(port, ca, url, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get({ hostname: "127.0.0.1", port, ca, path: url, headers, agent: false }, res => {
      const chunks = [];
      res.on("data", data => chunks.push(data));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    req.setTimeout(6000, () => req.destroy(Error("Loopback timed out")));
  });
}

async function localNginx(dir, test) {
  const port = await freePort();
  let rootPort;
  do { rootPort = await freePort(); } while (rootPort === port);
  const cwd = { cwd: dir, windowsHide: true };
  await fs.mkdir(path.join(dir, "logs"));
  await fs.writeFile(path.join(dir, "cert.cnf"), [
    "[req]", "prompt=no", "distinguished_name=dn", "x509_extensions=ext",
    "[dn]", "CN=localhost", "[ext]", "subjectAltName=IP:127.0.0.1", "",
  ].join("\n"));
  execFileSync(openssl, ["req", "-newkey", "rsa:2048", "-nodes", "-x509", "-days", "1",
    "-config", "cert.cnf", "-keyout", "test.key", "-out", "test.crt"], { ...cwd, stdio: "pipe" });
  const cert = await fs.readFile(path.join(dir, "test.crt"));
  const spki = new X509Certificate(cert).publicKey.export({ type: "spki", format: "der" });
  const pin = createHash("sha256").update(spki).digest("base64");
  const config = `
    daemon off;
    master_process off;
    error_log stderr;
    pid logs/nginx.pid;
    events { worker_connections 256; }
    http {
      access_log off;
      client_body_temp_path body;
      proxy_temp_path proxy;
      fastcgi_temp_path fastcgi;
      uwsgi_temp_path uwsgi;
      scgi_temp_path scgi;
      ssl_certificate test.crt;
      ssl_certificate_key test.key;
      types {
        text/html html; text/css css; application/javascript js;
        application/json json; application/manifest+json webmanifest;
        image/png png; image/jpeg jpg jpeg; image/webp webp; audio/mp4 m4a;
      }
      map $http_x_forwarded_host $site {
        default www;
        one.test one;
        two.test two;
        three.test three;
      }
      server {
        listen 127.0.0.1:${port} ssl;
        root $site;
        add_header Vary X-Forwarded-Host always;
        location / { try_files $uri $uri/ =404; }
      }
      server {
        listen 127.0.0.1:${rootPort} ssl;
        root www/verba-folio;
        location / { try_files $uri $uri/ =404; }
      }
    }`;
  await fs.writeFile(path.join(dir, "nginx.conf"), config);
  const args = ["-p", dir.replaceAll("\\", "/") + "/", "-e", "stderr", "-c", "nginx.conf"];
  const child = spawn(nginx, args, { ...cwd, stdio: ["ignore", "ignore", "pipe"] });
  let diagnostic = "";
  child.stderr.on("data", chunk => { diagnostic += chunk; });
  child.on("error", error => { diagnostic += error; });
  const exited = new Promise(ok => child.once("close", ok));
  const request = (url, headers) => get(port, cert, url, headers);
  try {
    for (let i = 0; ; i++) {
      try { await request("/"); break; }
      catch (e) {
        if (child.exitCode !== null || i >= 50 || !child.pid) throw Error(diagnostic || e.message);
        await delay(100);
      }
    }
    await test({ origin: "https://127.0.0.1:" + port, root: "https://127.0.0.1:" + rootPort + "/", request, pin });
  } finally {
    if (child.pid && child.exitCode === null) {
      // Only signal the test instance, whose private prefix owns the pid file.
      try { execFileSync(nginx, [...args, "-s", "quit"], { ...cwd, stdio: "pipe", timeout: 5000 }); }
      catch { child.kill(); }
      const force = setTimeout(() => child.kill(), 5000);
      await exited;
      clearTimeout(force);
    }
  }
}

async function checkRouting(request) {
  assert.equal((await request("/")).body.toString(), "default");
  for (const host of ["one", "two", "three"]) {
    const headers = { "X-Forwarded-Host": host + ".test" };
    assert.equal((await request("/", headers)).body.toString(), host);
    assert.equal((await request(prefix, headers)).status, 404);
  }
  assert.equal((await request(prefix + "missing.json")).status, 404);
  assert.equal((await request(prefix + "BUILD.json")).status, 404);
  assert.equal((await request(prefix + "sw.js")).headers["content-type"], "application/javascript");
  const manifest = await request(prefix + "manifest.webmanifest");
  assert.equal(manifest.headers["content-type"], "application/manifest+json");
  const app = JSON.parse(manifest.body);
  for (const name of ["id", "scope", "start_url"]) assert.equal(app[name], "./");
  const audio = await request(prefix + "content/audio/cet6-2025-12-set1.m4a", { Range: "bytes=8-39" });
  assert.equal(audio.status, 206);
  assert.equal(audio.headers["content-type"], "audio/mp4");
  assert.match(audio.headers["content-range"], /^bytes 8-39\/\d+$/);
  assert.equal(audio.body.length, 32);
}

async function checkContent(page, base) {
  await page.goto(base.slice(0, -1));
  assert.equal(new URL(page.url()).pathname, prefix);
  await page.locator("#folio-home .folio-start").click();
  await page.locator("#page-root h1").first().waitFor();
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.ready).scope), base);
  assert.equal(await page.evaluate(async () => {
    const revision = VerbaAssetsConfig.shellRevision;
    if (!/^[a-f0-9]{64}$/.test(revision)) return false;
    const scripts = [...document.querySelectorAll("link[rel=stylesheet],script[src]")].map(el => el.src || el.href);
    if (!navigator.serviceWorker.controller.scriptURL.endsWith("sw.js?vf=" + revision)) return false;
    for (const url of scripts) {
      if (!url.endsWith("?vf=" + revision) || !await caches.match(url)) return false;
    }
    return scripts.length > 10;
  }), true, "the HTML, installed worker and offline cache must select the same revision");
  assert.equal(await page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration("/"))), false);
  assert.deepEqual(await page.evaluate(async () => {
    const cfg = VerbaAssetsConfig;
    const lib = VerbaWebContent.create({ enabled: cfg.papers, revision: cfg.paperRevision, indexRevision: cfg.indexRevision });
    const rows = await lib.loadIndex();
    for (const exam of ["cet4", "cet6", "kaoyan"]) {
      const p = await lib.loadPaper(rows.find(row => row.exam === exam).paper_key);
      if (!p.sections.length) throw Error("No sections for " + exam);
    }
    const plugins = VerbaPlugins.createManager();
    await plugins.refreshCatalog();
    const items = plugins.list();
    await plugins.install(items[0].id);
    const books = await (await fetch("./dicts-catalog.json")).json();
    for (const book of books) {
      const raw = await (await fetch("./content/dicts/" + book.id + ".json")).json();
      if (raw.length !== book.length) throw Error("Incomplete " + book.id);
    }
    return [rows.length, books.length, items.length, !!plugins.getInstalled(items[0].id), cfg.selfHosted];
  }), [168, 12, 18, true, true]);

  await page.goto(base + "?page=workbench");
  await page.locator("#paper-picker").selectOption("2025-12-1");
  await page.locator('[data-paper-section="listening"]').click();
  const audio = page.locator(".listening-panel audio");
  await page.waitForFunction(() => document.querySelector(".listening-panel audio")?.readyState >= 1);
  assert.equal(await audio.evaluate(el => el.currentSrc), base + "content/audio/cet6-2025-12-set1.m4a");
  const seek = async time => {
    await audio.evaluate((el, t) => { el.pause(); el.muted = true; el.currentTime = t; }, time);
    await page.waitForFunction(() => !document.querySelector(".listening-panel audio").seeking);
  };
  await seek(15);
  await page.locator('[data-marker="a"]').click();
  await seek(17);
  await page.locator('[data-marker="b"]').click();
  await audio.evaluate(el => el.play());
  await page.waitForFunction(() => {
    const el = document.querySelector(".listening-panel audio");
    return !el.paused && el.currentTime >= 15 && el.currentTime < 17;
  });
  await audio.evaluate(el => el.pause());
  await page.locator(".listening-panel [data-clear]").click();
  await page.locator("[data-audio-cache]").click();
  await page.locator("[data-audio-cache]").filter({ hasText: "已离线缓存" }).waitFor();
  await page.locator(".question-box .option-btn[data-letter=A]").first().click();
  await page.waitForFunction(() => document.querySelector(".question-box")?.textContent.includes("已作答：A"));
  await page.goto(base + "?page=studio");
  await page.locator(".ws-list button").first().click();
  await page.locator("#ws-editor").fill("Keep my draft after rollback.");
  await page.waitForFunction(k => localStorage.getItem(k)?.includes("Keep my draft after rollback."), key);
  await page.goto(base + "?page=today");
}

async function offline(page, base) {
  const context = page.context();
  await context.setOffline(true);
  try {
    await page.goto(base + "?page=workbench", { waitUntil: "domcontentloaded" });
    await page.locator("#paper-picker").selectOption("2025-12-1");
    await page.locator('[data-paper-section="listening"]').click();
    await page.waitForFunction(() => document.querySelector(".listening-panel audio")?.src.startsWith("blob:"));
    await page.locator(".listening-panel audio").evaluate(el => { el.muted = true; return el.play(); });
    await page.waitForFunction(() => document.querySelector(".listening-panel audio").currentTime > 0);
    await page.waitForFunction(() => document.querySelector(".question-box")?.textContent.includes("已作答：A"));
    assert.ok(await page.evaluate(k => JSON.parse(localStorage.getItem(k)).webRecords.compositions
      .some(row => row.draft === "Keep my draft after rollback."), key));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  } finally {
    await context.setOffline(false);
  }
  await page.goto(base + "?page=today");
}

async function migrate(page, root, base) {
  const draft = "Draft from a separate origin.";
  const drafts = () => page.evaluate(k =>
    JSON.parse(localStorage.getItem(k)).webRecords.compositions.map(row => row.draft).sort(), key);
  await page.goto(root + "?page=studio");
  assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.ready).scope), root);
  await page.locator(".ws-list button").nth(2).click();
  await page.locator("#ws-editor").fill(draft);
  await page.waitForFunction(([k, text]) => localStorage.getItem(k).includes(text), [key, draft]);
  await page.goto(root + "?page=sync");
  assert.deepEqual(await drafts(), [draft]);
  await page.locator("#export-encrypted-json-btn").click();
  const dialog = page.getByRole("dialog", { name: "加密导出备份" });
  await dialog.getByLabel("备份口令").fill("test-pass");
  const [download] = await Promise.all([page.waitForEvent("download"),
    dialog.getByRole("button", { name: "加密导出" }).click()]);
  const buffer = await fs.readFile(await download.path());
  assert.equal(JSON.parse(buffer).format, "verba-folio-encrypted-1");
  await page.goto(base + "?page=sync");
  const before = ["Keep my draft after rollback."];
  assert.deepEqual(await drafts(), before);
  await page.locator("#import-json-input").setInputFiles({ name: "test.json", mimeType: "application/json", buffer });
  const unlock = page.getByRole("dialog", { name: "解密学习备份" });
  await unlock.locator("input").fill("test-pass");
  await unlock.getByRole("button", { name: "解密并预览" }).click();
  const preview = page.getByRole("dialog", { name: "导入前变更预览" });
  await preview.waitFor();
  assert.deepEqual(await drafts(), before, "preview cannot write before confirmation");
  await preview.getByRole("button", { name: "确认合并" }).click();
  // A closed dialog leaves the accessibility tree before its close event
  // resolves the import. Wait for the application's post-save acknowledgement.
  const status = page.locator("#cloud-status-line");
  await status.filter({ hasText: /已合并导入备份|导入失败|请重新选择文件预览/ }).waitFor();
  assert.match(await status.textContent(), /已合并导入备份/);
  const merged = [...before, draft].sort();
  assert.deepEqual(await drafts(), merged);
  await page.reload();
  assert.deepEqual(await drafts(), merged);
  await page.goto(root);
  assert.deepEqual(await drafts(), [draft]);
  console.log("Root -> separate subpath origin: encrypted export, preview, merge and source preservation OK");
}

async function exercise(dir, live, standby, { request, origin, root, pin }) {
  await checkRouting(request);
  const base = origin + prefix;
  // Only trust this run's throwaway certificate. No machine trust-store changes.
  const browser = await chromium.launch({
    channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL,
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
    args: ["--ignore-certificate-errors-spki-list=" + pin,
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
  });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 },
      reducedMotion: "reduce", isMobile: true, hasTouch: true });
    await context.addInitScript(k => {
      if (!localStorage.getItem(k)) localStorage.setItem(k, JSON.stringify({ onboardingVersion: 99 }));
    }, key);
    const errors = [];
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on("pageerror", error => errors.push(error.message));
    page.on("response", res => {
      if (res.url().startsWith(origin) && res.status() >= 400) errors.push(res.status() + " " + res.url());
    });
    await checkContent(page, base);
    await offline(page, base);
    await migrate(page, root, base);
    await page.goto(base + "?page=today");
    console.log("HTTPS subpath: scope, redirects, 3 sibling roots, ranges, papers, plugins, books, A-B and offline playback OK");

    const current = () => page.evaluate(async () =>
      (await (await fetch("./styles-tokens.css")).text()).includes("self-host QA version B"));
    const other = "verba-folio-shell:" + origin + "/sibling/:protected";
    await page.evaluate(name => caches.open(name).then(() => true), other);
    assert.equal(await current(), false);
    const previous = path.join(dir, "previous");
    for (const upgrade of [true, false]) {
      await fs.rename(live, upgrade ? previous : standby);
      await fs.rename(upgrade ? standby : previous, live);
      await page.evaluate(async () => (await navigator.serviceWorker.ready).update());
      await page.locator("#update-notice").waitFor({ state: "visible" });
      assert.equal(await current(), !upgrade, "a waiting worker must not change the running page");
      for (const width of [375, 390, 430]) {
        await page.setViewportSize({ width, height: 812 });
        const clear = await page.evaluate(() => {
          const box = document.querySelector("#update-notice").getBoundingClientRect();
          const nav = document.querySelector("#mobile-bottom-nav").getBoundingClientRect();
          return nav.height > 0 && box.bottom <= nav.top && box.left >= 0 && box.right <= innerWidth;
        });
        assert.ok(clear, "update banner overlaps navigation at " + width);
      }
      try {
        await Promise.all([
          page.waitForEvent("load"),
          page.locator("#update-notice [data-refresh]").click({ timeout: 6000 }),
        ]);
      } catch (error) {
        console.error("Update state:", await page.locator("#update-notice").innerText());
        throw error;
      }
      await page.waitForFunction(() => !!navigator.serviceWorker.controller);
      assert.equal(await current(), upgrade);
      const keys = await page.evaluate(() => caches.keys());
      assert.ok(keys.includes(other));
      assert.equal(keys.filter(k => k.startsWith("verba-folio-shell:" + base + ":")).length, 1);
      await offline(page, base);
      await checkRouting(request);
      console.log((upgrade ? "A -> B" : "B -> A") + ": worker activated, offline answers, audio and draft preserved");
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}

async function main() {
  if (!process.env.VERBA_WEB_ROOT) throw Error("Point VERBA_WEB_ROOT at an extracted self-host ZIP");
  const site = await fs.realpath(process.env.VERBA_WEB_ROOT);
  const dir = await fs.mkdtemp(path.join(tmpdir(), "verba-host-"));
  try {
    for (const name of ["www", "one", "two", "three"]) {
      await fs.mkdir(path.join(dir, name));
      await fs.writeFile(path.join(dir, name, "index.html"), name === "www" ? "default" : name);
    }
    const live = path.join(dir, "www", "verba-folio");
    const standby = path.join(dir, "next");
    await fs.cp(site, live, { recursive: true });
    await fs.cp(site, standby, { recursive: true });
    const worker = path.join(standby, "sw.js");
    const source = await fs.readFile(worker, "utf8");
    assert.match(source, /const SHELL_REVISION = "[a-f0-9]{64}";/);
    await fs.writeFile(worker, source.replace(/^const SHELL_REVISION = .*$/m, 'const SHELL_REVISION = "test-B";'));
    await fs.appendFile(path.join(standby, "styles-tokens.css"), "\n/* self-host QA version B */\n");
    await localNginx(dir, server => exercise(dir, live, standby, server));
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

main().catch(e => { console.error(e); process.exitCode = 1; });
