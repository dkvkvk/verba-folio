// Run with Playwright installed. VERBA_SCREENSHOTS optionally names a local output directory.
const assert = require("node:assert/strict");
const { mkdir, readFile } = require("node:fs/promises");
const { createServer } = require("node:http");
const { extname, join, resolve } = require("node:path");
const { chromium } = require("playwright");

const webRoot = resolve(process.env.VERBA_WEB_ROOT || join(__dirname, "../web"));
const screenshots = process.env.VERBA_SCREENSHOTS && resolve(process.env.VERBA_SCREENSHOTS);
const types = new Map([
  [".html", "text/html"], [".css", "text/css"], [".js", "text/javascript"],
  [".svg", "image/svg+xml"], [".json", "application/json"],
  [".webmanifest", "application/manifest+json"], [".png", "image/png"], [".m4a", "audio/mp4"], [".tsv", "text/plain"],
]);
const sizes = [[390, 844], [768, 1024], [1366, 900], [1920, 1080]];
const presets = ["oxford", "modern", "notebook"];
const schemes = ["light", "dark"];
const paperKey = "cet6-2025-12-sample";
const sampleText = "Public libraries in rapidly digitizing cities have quietly reinvented themselves as civic workshops rather than silent warehouses of print.";
const highlights = ["Public libraries", "digitizing cities", "civic workshops"].map((text, index) => ({
  id: "fixture-" + index, paper_key: paperKey, target: "passage",
  start: sampleText.indexOf(text), end: sampleText.indexOf(text) + text.length,
  text, color: ["yellow", "green", "blue"][index], updated_at: index + 1, deleted: false,
  note: "复盘这处搭配的语境。",
}));
const coreViews = [
  { name: "today", route: "today", panel: ".today-focus-grid" },
  { name: "reading", route: "workbench", panel: "#passage-area", localScope: ".workbench-grid" },
  { name: "spelling", route: "vocab", mode: "spelling", panel: "#vocab-input", localScope: ".vocab-card" },
  { name: "listening", route: "workbench", click: "button:has-text('逐句听写')", panel: ".listening-dictation", localScope: ".listening-panel" },
  { name: "notebook", route: "mistakes", click: '[data-mistakes-tab="phrases"]', panel: ".phrasebook-card", localScope: "#phrase-results" },
  { name: "sync", route: "sync", panel: "#vf-mode" },
  { name: "workbench", route: "workbench", click: "#workshop-toggle", panel: "#workshop-draft", localScope: ".workshop-grid" },
];
const extraViews = [
  { name: "analytics", route: "analytics", panel: "#srs-forecast-title", localScope: ".srs-stage-grid" },
  { name: "assistant", route: "assistant", panel: "#ai-prompt-input", localScope: ".ai-layout" },
  { name: "settings", route: "settings", panel: "#set-preset" },
];

function serve() {
  return createServer(async (request, response) => {
    const pathname = new URL(request.url, "http://localhost").pathname;
    const name = pathname === "/" ? "index.html" : pathname.slice(1);
    const type = (/^[\w.-]+$/.test(name) || /^content\/(?:papers\/)?[\w-]+\.json$/.test(name)
      || /^content\/audio\/[\w-]+\.m4a$/.test(name)) && types.get(extname(name));
    if (!type) { response.writeHead(404).end(); return; }
    try {
      const file = await readFile(join(webRoot, name));
      response.writeHead(200, { "Content-Type": type + (type === "image/png" || type === "audio/mp4" ? "" : "; charset=utf-8") }).end(file);
    } catch (error) {
      response.writeHead(error.code === "ENOENT" ? 404 : 500).end();
    }
  });
}

function seed({ preset, scheme, highlights, paperKey }) {
  const key = "verba_folio_web_state_v1";
  if (localStorage.getItem(key)) return;
  localStorage.setItem(key, JSON.stringify({
    preset, onboardingVersion: 99, starterVocabLoaded: true, starterPhonesVersion: 1,
    ui: { selectedPaperId: paperKey },
    webRecords: { highlights },
    snapshot: { vocabulary: [
      { term: "accommodation", meaning: "住宿；和解", contexts: [{ sentence: "The public library provides accommodation for a wide range of learners.", paper_key: paperKey }] },
      { term: "mentorship", meaning: "指导；导师制" },
    ], vocab_study: { settings: { theme_mode: { value: scheme, at: 1 } } } },
  }));
}

function inspectView(localScope) {
  const viewport = document.documentElement.clientWidth;
  const overflow = Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) - viewport;
  const localOverflow = localScope ? [...document.querySelectorAll(localScope)].filter((el) =>
    el.scrollWidth > el.clientWidth + 1 || el.getBoundingClientRect().right > viewport + 1).map((el) => el.className || el.id) : [];
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const paint = canvas.getContext("2d", { willReadFrequently: true });
  const cache = new Map();
  const channels = (color) => {
    if (cache.has(color)) return cache.get(color);
    paint.clearRect(0, 0, 1, 1);
    paint.fillStyle = color;
    paint.fillRect(0, 0, 1, 1);
    const pixel = Array.from(paint.getImageData(0, 0, 1, 1).data, (value) => value / 255);
    cache.set(color, pixel);
    return pixel;
  };
  const over = (front, back) => {
    const alpha = front[3] + back[3] * (1 - front[3]);
    return alpha ? [0, 1, 2].map((i) =>
      (front[i] * front[3] + back[i] * back[3] * (1 - front[3])) / alpha).concat(alpha) : [0, 0, 0, 0];
  };
  const luminance = (rgb) => [0.2126, 0.7152, 0.0722].reduce((sum, factor, i) =>
    sum + factor * (rgb[i] <= 0.04045 ? rgb[i] / 12.92 : ((rgb[i] + 0.055) / 1.055) ** 2.4), 0);
  const backgrounds = new Map();
  const background = (el) => {
    if (!el) return [1, 1, 1, 1];
    if (!backgrounds.has(el)) {
      const color = channels(getComputedStyle(el).backgroundColor);
      backgrounds.set(el, color[3] === 1 ? color : over(color, background(el.parentElement)));
    }
    return backgrounds.get(el);
  };
  const candidates = document.querySelectorAll("main *, .mobile-bar *, .sidebar *, dialog[open] *");
  const misses = [];
  let checked = 0;
  let minimum = Infinity;
  function recordContrast(el, inkStyle, opacity, label, selector) {
    const surface = background(el);
    const ink = channels(inkStyle).slice();
    ink[3] *= opacity;
    const a = luminance(over(ink, surface)) + 0.05;
    const b = luminance(surface) + 0.05;
    const ratio = Math.max(a, b) / Math.min(a, b);
    checked++;
    minimum = Math.min(minimum, ratio);
    if (ratio < 4.5) misses.push({ label: label.trim().slice(0, 32), selector, ratio: Number(ratio.toFixed(2)) });
  }
  for (const el of candidates) {
    const directText = Array.from(el.childNodes).some((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
    if ((!directText && !el.matches("select, input:not([type=checkbox], [type=range]), textarea")) ||
        el.matches(":disabled, option, [aria-hidden=true]") || !el.getClientRects().length) continue;
    const style = getComputedStyle(el);
    if (style.visibility !== "visible" || style.opacity === "0" || style.color === "transparent") continue;
    const selector = el.id || el.className || el.localName;
    if (el.matches(":placeholder-shown")) {
      const placeholder = getComputedStyle(el, "::placeholder");
      if (Number(placeholder.opacity) && channels(placeholder.color)[3]) {
        recordContrast(el, placeholder.color, Number(placeholder.opacity) * Number(style.opacity), el.placeholder, selector);
      }
    }
    recordContrast(el, style.color, Number(style.opacity), el.textContent || el.getAttribute("aria-label") || el.id, selector);
  }
  return { overflow, localOverflow, checked, minimum, misses };
}

async function verifyFirstPaint(context, base, preset, scheme) {
  const page = await context.newPage();
  let unblock;
  const blocked = new Promise((resolve) => { unblock = resolve; });
  await page.route(/\/app\.js(?:\?.*)?$/, async (route) => { await blocked; await route.continue(); });
  try {
    await page.emulateMedia({ colorScheme: scheme === "dark" ? "light" : "dark" });
    // Keep the main bootstrap blocked while reading the already-applied shell colors.
    await page.goto(base + "?page=today", { waitUntil: "commit" });
    await page.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue("--bg").trim());
    const shell = await page.evaluate(() => ({
      theme: document.documentElement.dataset.theme,
      preset: document.documentElement.dataset.preset,
      canvas: getComputedStyle(document.documentElement).backgroundColor,
      // The cover heading can still be in the DOM before home.js unwraps the study shell.
      coverVisible: !!document.getElementById("folio-home")?.getClientRects().length,
      appStarted: !!document.querySelector("#page-root h1"),
    }));
    assert.equal(shell.coverVisible, false, "cover flashed before the study workspace");
    assert.equal(shell.appStarted, false, "study workspace started before app.js");
    assert.equal(shell.theme, scheme, "first paint theme");
    assert.equal(shell.preset, preset, "first paint preset");
    const channel = Number(shell.canvas.match(/\d+/)?.[0]);
    assert.ok(scheme === "dark" ? channel < 60 : channel > 200, "first paint background " + shell.canvas);
  } finally {
    unblock();
    await page.close();
  }
}

async function verifyKeyboard(page, base, width) {
  await page.goto(base + "?page=sync");
  const token = page.locator("#vf-password");
  const commands = page.locator("#commands");
  const shortcuts = page.locator("#shortcuts");
  await token.press("Control+k");
  await token.press("?");
  assert.equal(await commands.isVisible(), false, "command shortcut captured password input");
  assert.equal(await shortcuts.isVisible(), false, "help shortcut captured password input");
  await page.evaluate(() => {
    document.body.focus();
    document.activeElement.blur();
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, isComposing: true }));
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "?", bubbles: true, isComposing: true }));
  });
  assert.equal(await commands.isVisible(), false, "command shortcut captured IME");
  assert.equal(await shortcuts.isVisible(), false, "help shortcut captured IME");

  const trigger = page.locator("#export-encrypted-json-btn");
  await trigger.focus();
  await page.keyboard.press("Control+k");
  await commands.waitFor({ state: "visible" });
  await page.keyboard.press("?");
  assert.equal(await shortcuts.isVisible(), false, "help opened over another dialog");
  await page.keyboard.press("Escape");
  await commands.waitFor({ state: "hidden" });
  await page.waitForFunction(() => document.activeElement.id === "export-encrypted-json-btn");

  await trigger.press("Enter");
  const modal = page.getByRole("dialog", { name: "加密导出备份" });
  await modal.waitFor({ state: "visible" });
  assert.equal(await modal.locator('input[type="password"]').evaluate((input) => document.activeElement === input), true);
  const modalLayout = await page.evaluate(inspectView, "dialog[open]");
  assert.deepEqual(modalLayout.localOverflow, []);
  assert.equal(modalLayout.overflow, 0);
  assert.deepEqual(modalLayout.misses, []);
  await page.keyboard.press("Escape");
  await page.locator('dialog[aria-label="加密导出备份"]').waitFor({ state: "detached" });
  await page.waitForFunction(() => document.activeElement.id === "export-encrypted-json-btn");

  const file = page.locator("#import-json-input");
  await page.keyboard.press("Tab");
  assert.equal(await file.evaluate((input) => document.activeElement === input), true, "backup chooser skipped by Tab");
  assert.equal(await file.evaluate((input) => getComputedStyle(input.labels[0]).outlineStyle), "solid");

  if (width === 390) {
    const menu = page.locator("#menu-toggle");
    await menu.press("Enter");
    await page.waitForFunction(() => document.activeElement.dataset.page === "sync");
    const sidebar = await page.locator("#sidebar").evaluate((drawer) => ({
      height: drawer.clientHeight, viewport: window.innerHeight,
    }));
    assert.ok(sidebar.height <= sidebar.viewport, "mobile drawer extends beyond viewport");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.activeElement.id === "menu-toggle");
    assert.equal(await menu.getAttribute("aria-expanded"), "false");
    await menu.press("Enter");
    await page.locator("#open-shortcuts-btn").click();
    await shortcuts.waitFor({ state: "visible" });
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.activeElement.id === "menu-toggle");
    assert.equal(await menu.getAttribute("aria-expanded"), "false");
  }
}

async function checkWorkbenchSections(browser, base) {
  let checks = 0;
  for (const colorScheme of schemes) for (const [width, height] of sizes) {
    const context = await browser.newContext({ viewport: { width, height }, colorScheme, reducedMotion: "reduce" });
    try {
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
      await page.goto(base + "?page=workbench");
      await page.locator("#paper-picker").selectOption("2025-12-1");
      await page.locator('[data-paper-section="cloze"]').click();
      await page.locator('#paper-question-26 [data-letter="A"]').click();
      if (width >= 960) {
        await page.locator(".workbench-paired").evaluate((grid) => {
          window.scrollBy(0, grid.getBoundingClientRect().top - 16);
          const right = grid.querySelector(".workbench-questions");
          right.scrollTop = right.scrollHeight;
        });
      } else await page.locator("#paper-question-34").evaluate((question) => question.scrollIntoView({ block: "center" }));
      const metrics = await page.evaluate(() => {
        const card = document.querySelector(".workbench-passage-card");
        const box = card.getBoundingClientRect();
        const q = document.querySelector("#paper-question-34");
        const qBox = q.getBoundingClientRect();
        const grid = q.querySelector(".option-grid");
        return { position: getComputedStyle(card).position, overflowY: getComputedStyle(card).overflowY,
          top: box.top, bottom: box.bottom, questionTop: qBox.top, questionBottom: qBox.bottom,
          columns: getComputedStyle(grid).gridTemplateColumns.split(" ").length, options: grid.children.length };
      });
      assert.equal(metrics.options, 15);
      assert.ok(metrics.columns >= 2);
      assert.ok(metrics.questionTop >= 0 && metrics.questionBottom <= height);
      if (width >= 960) {
        assert.equal(metrics.position, "sticky");
        assert.equal(metrics.overflowY, "auto");
        assert.ok(Math.abs(metrics.top - 16) <= 1 && metrics.bottom <= height, JSON.stringify(metrics));
        assert.ok(metrics.columns >= 3);
        const right = await page.locator(".workbench-questions").evaluate((pane) => ({
          position: pane.scrollTop, maximum: pane.scrollHeight - pane.clientHeight,
        }));
        assert.ok(right.position > 0 && Math.abs(right.position - right.maximum) <= 1, JSON.stringify(right));
        const currentScroll = await page.evaluate(() => window.scrollY);
        const leftScroll = await page.locator(".workbench-passage-text").evaluate((pane) => {
          pane.scrollTop = 150;
          return pane.scrollTop;
        });
        assert.ok(leftScroll > 0);
        assert.equal(await page.evaluate(() => window.scrollY), currentScroll);
        await page.locator(".workbench-passage-text").evaluate((pane) => { pane.scrollTop = 0; });
      } else {
        assert.equal(metrics.position, "static");
        assert.equal(metrics.overflowY, "auto");
        const pane = page.locator(".workbench-questions");
        const offset = await pane.evaluate(node => node.scrollTop);
        assert.ok(offset > 0);
        await page.locator('button[data-pane="passage"]').click();
        assert.equal(await pane.isVisible(), false);
        await page.locator(".workbench-passage-card").evaluate(node => { node.scrollTop = 132; });
        await page.locator('button[data-pane="answers"]').click();
        const max = await pane.evaluate(node => node.scrollHeight - node.clientHeight);
        assert.equal(await pane.evaluate(node => node.scrollTop), Math.min(offset, max));
        await page.locator('button[data-pane="split"]').click();
        assert.equal(await pane.evaluate(node => node.scrollTop), offset);
        assert.ok(await page.locator(".workbench-passage-card").evaluate(node => node.scrollTop > 0));
        await page.locator("#paper-question-34").evaluate((question) => question.scrollIntoView({ block: "center" }));
      }
      const audit = await page.evaluate(inspectView, ".workbench-grid");
      assert.ok(audit.overflow <= 1 && audit.localOverflow.length === 0 && audit.misses.length === 0, JSON.stringify(audit));
      assert.match(await page.locator('.shared-bank [data-letter="A"]').innerText(), /26/);
      assert.deepEqual(errors, []);
      if (screenshots && [390, 1366].includes(width)) {
        await page.screenshot({ path: join(screenshots, `workbench-cloze-${colorScheme}-${width}x${height}.png`) });
        if (width === 390) {
          await page.evaluate(() => window.scrollTo(0, 0));
          await page.screenshot({ path: join(screenshots, `workbench-sections-${colorScheme}-${width}x${height}.png`) });
        }
      }
      checks++;
    } finally { await context.close(); }
  }
  console.log(`Workbench sections: ${checks} desktop and mobile layout checks passed`);
}

async function checkHandsetFlow(browser, base) {
  const widths = [320, 360, 375, 390, 412, 430];
  for (const [i, width] of widths.entries()) {
    const context = await browser.newContext({
      viewport: { width, height: width < 375 ? 700 : 812 }, reducedMotion: "reduce",
      isMobile: true, hasTouch: true, serviceWorkers: "block", colorScheme: schemes[i % 2],
    });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.addInitScript(preset => localStorage.setItem("verba_folio_web_state_v1",
        JSON.stringify({ onboardingVersion: 99, exam: "cet6", preset })), presets[i % presets.length]);
      const fits = async label => assert.ok(await page.evaluate(() =>
        document.documentElement.scrollWidth <= innerWidth), `${width}px: ${label} overflow`);
      const aboveNav = async locator => {
        const rect = await locator.boundingBox(), nav = await page.locator("#mobile-bottom-nav").boundingBox();
        assert.ok(rect.y + rect.height <= nav.y, `${width}px: ${locator} obscured by bottom nav`);
      };
      await page.goto(base + "?page=today");
      await page.click('[data-mobile-page="vocab"]');
      await page.click("#vocab-library-open");
      const third = page.locator("#vocab-library-results li").nth(2);
      await third.waitFor();
      await fits("word list");
      if (width >= 375) await aboveNav(third);
      assert.equal(await page.locator(".vocab-batch").isVisible(), false);
      assert.equal(await page.locator("#vocab-library-results [data-select-word]").count(), 0);
      assert.equal(await page.locator("#vocab-library-search:focus").count(), 0);
      await page.click("#vocab-multiselect");
      await page.locator("#vocab-library-results [data-select-word]").first().check();
      await fits("word selection");
      await page.click("#vocab-multiselect");
      await page.fill("#vocab-library-search", "advance");
      await page.locator("#vocab-library-results li").nth(2).waitFor({ state: "detached" });
      await page.click("#vocab-new");
      await page.locator("#word-editor[open]").waitFor();
      await fits("editor");
      await page.goBack();
      await page.locator("#word-editor").waitFor({ state: "hidden" });
      await page.locator("#vocab-library-open").waitFor();
      assert.equal(await page.inputValue("#vocab-library-search"), "advance");
      await page.click('[data-mobile-page="mistakes"]');
      await page.click("#review-start");
      const paper = page.locator('[data-lib-open="2025-12-1"]');
      await paper.waitFor();
      await fits("library");
      if (width >= 375) await aboveNav(page.locator(".paper-lib-card").nth(2));
      await page.locator(".library-year summary").first().click();
      await page.fill("#wb-lib-search", "2025");
      await page.locator("#wb-lib-search").blur();
      await paper.evaluate(el => window.scrollBy(0, el.getBoundingClientRect().top - 140));
      const y = await page.evaluate(() => scrollY);
      assert.ok(y > 0);
      await paper.click();
      await page.click('[data-paper-section="reading2"]');
      const question = page.locator("#paper-question-51");
      await question.waitFor();
      const rect = await question.boundingBox();
      assert.ok(rect.y > 0 && rect.y + 80 < page.viewportSize().height, `${width}px: first question off screen`);
      await fits("reading");
      const grip = page.locator(".reader-grip");
      const from = Number(await grip.getAttribute("aria-valuenow"));
      await grip.press("ArrowUp");
      assert.equal(Number(await grip.getAttribute("aria-valuenow")), from - 5);
      await page.click('button[data-step="1"]');
      await page.click('#paper-question-52 [data-letter="B"]');
      assert.match(await page.locator(".reader-actions [aria-live]").innerText(), /答对了|正确/);
      await fits("answer feedback");
      const passage = page.locator(".workbench-passage-card");
      await passage.evaluate(el => { el.scrollTop = 113; });
      const positions = () => page.evaluate(() => [".workbench-passage-card", ".workbench-questions"]
        .map(selector => document.querySelector(selector).scrollTop));
      const before = await positions();
      assert.ok(before.every(v => v > 0), JSON.stringify(before));
      await page.goBack();
      await question.waitFor({ state: "detached" });
      await page.goBack();
      await paper.waitFor();
      assert.equal(await page.inputValue("#wb-lib-search"), "2025");
      assert.equal(await page.evaluate(() => scrollY), y, `${width}px: browser back to library`);
      await page.goForward();
      await page.locator("[data-paper-section]").first().waitFor();
      await page.goForward();
      await question.waitFor();
      assert.deepEqual(await positions(), before);
      assert.match(await page.locator(".reader-actions span").innerText(), /52/);
      assert.ok(await page.locator('#paper-question-52 [data-letter="B"]').evaluate(el =>
        ["wrong", "correct", "selected"].some(cls => el.classList.contains(cls))));
      await page.click("#workbench-view-library");
      await paper.waitFor();
      assert.equal(await page.evaluate(() => scrollY), y, `${width}px: toolbar back to library`);
      await page.click("#library-back");
      await page.locator("#review-start, .review-filter").first().waitFor();
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  }
  // An actual long reading item on a short phone, without dragging the divider first.
  const small = await browser.newContext({ viewport: { width: 375, height: 667 },
    isMobile: true, hasTouch: true, reducedMotion: "reduce", serviceWorkers: "block" });
  try {
    const page = await small.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(base + "?page=today");
    await page.locator('[data-paper="2026-06-1"]').first().waitFor();
    await page.click("#go-practice-top");
    await page.click('[data-paper-section="reading2"]');
    const second = page.locator("#paper-question-51 [data-letter=B]");
    await second.waitFor();
    assert.ok(await second.evaluate(button => {
      const pane = button.closest(".workbench-questions").getBoundingClientRect();
      const rect = button.getBoundingClientRect();
      return rect.top >= pane.top && rect.bottom <= Math.min(pane.bottom, innerHeight);
    }), "At least two complete options should be visible at 375×667");
    await page.click('button[data-step="1"]');
    await page.click('#paper-question-52 [data-letter="A"]');
    assert.match(await page.locator(".reader-actions span").innerText(), /选 A · 正确 B/);
    const source = page.locator(".workbench-passage-card");
    const heading = page.locator(".reader-heading");
    const start = (await source.boundingBox()).y;
    await source.evaluate(node => { node.scrollTop = 188; });
    await heading.waitFor();
    assert.ok((await source.boundingBox()).y <= start - 40, "Collapse a full toolbar row while reading");
    assert.ok(await page.locator(".workbench-sheet-popover summary").isVisible());
    assert.ok(await page.locator("#workbench-view-library").isVisible());
    await page.reload();
    await heading.waitFor();
    assert.equal(await source.evaluate(node => node.scrollTop), 188);
    assert.match(await page.locator(".reader-actions span").innerText(), /52.*选 A · 正确 B/s);
    assert.equal(await page.locator('#paper-question-52 [data-letter="A"]').getAttribute("aria-pressed"), "true");
    await page.setViewportSize({ width: 1024, height: 760 });
    await page.locator("#paper-picker").waitFor();
    await page.setViewportSize({ width: 375, height: 667 });
    await heading.waitFor();
    assert.equal(await source.evaluate(node => node.scrollTop), 188, "Keep the passage offset across rotation");
    await heading.click();
    assert.ok(await page.locator('[data-paper-section="reading2"]').evaluate(tab => {
      const bounds = tab.parentElement.getBoundingClientRect(), rect = tab.getBoundingClientRect();
      return rect.left >= bounds.left && rect.right <= bounds.right;
    }), "The active tab should remain in view when unfolding the header");
    await source.evaluate(node => { node.scrollTop = 230; });
    await page.locator(".wb-tools summary").click();
    assert.ok(await page.locator("#timed-study").isVisible());
  } finally { await small.close(); }
  console.log("Mobile reading, history, library and word actions passed at", widths.join(", "));
}

async function main() {
  const site = serve();
  let browser;
  const failures = [];
  let viewsChecked = 0, textPairs = 0, images = 0, keyboardChecks = 0, lowest = Infinity;
  try {
    await new Promise((ready, reject) => { site.once("error", reject); site.listen(0, "127.0.0.1", ready); });
    const base = "http://127.0.0.1:" + site.address().port + "/";
    browser = await chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL,
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
    if (screenshots) await mkdir(screenshots, { recursive: true });
    if (process.argv.includes("--workbench-sections")) {
      await checkWorkbenchSections(browser, base);
      await checkHandsetFlow(browser, base);
      return;
    }
    for (const preset of presets) for (const scheme of schemes) for (const [width, height] of sizes) {
      const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme,
        isMobile: width < 920, hasTouch: width < 920, serviceWorkers: "block", reducedMotion: "reduce" });
      const label = preset + "/" + scheme + "/" + width + "x" + height;
      try {
        await context.addInitScript(seed, { preset, scheme, highlights, paperKey });
        // Audit the local shell only and make accidental external requests deterministic.
        await context.route("**/*", (route) => {
          const url = route.request().url();
          if (url.startsWith(base)) return route.continue();
          if (process.env.VERBA_WEB_ROOT && url.startsWith("https://fonts.googleapis.com/")) {
            return route.fulfill({ contentType: "text/css", body: "" });
          }
          return route.abort();
        });
        if (width === 1366) await verifyFirstPaint(context, base, preset, scheme).catch((error) => failures.push(label + ": " + error.message));
        const page = await context.newPage();
        page.setDefaultTimeout(3500);
        const errors = [];
        page.on("pageerror", (error) => errors.push(error.message));
        page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
        const views = process.env.VERBA_WEB_ROOT ? coreViews : [...coreViews, ...extraViews];
        for (const view of views) {
          const tag = label + "/" + view.name;
          try {
            errors.length = 0;
            await page.goto(base + "?page=" + view.route);
            if (view.mode) await page.locator("#vocab-mode").selectOption(view.mode);
            if (view.name === "listening") {
              const summary = page.locator("details#workbench-listening:not([open]) > summary");
              if (await summary.isVisible()) await summary.click();
            }
            if (view.click) await page.locator(view.click).first().click();
            const panel = page.locator(view.panel).first();
            await panel.waitFor();
            if (view.name === "today") {
              await page.keyboard.press("Tab");
              const focus = await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle);
              if (focus === "none") failures.push(tag + ": first keyboard focus lacks outline");
            }
            const result = await page.evaluate(inspectView, view.localScope);
            if (errors.length) failures.push(tag + ": " + [...new Set(errors)].join(" | "));
            if (result.overflow > 1 || result.localOverflow.length) failures.push(tag + ": overflow " + result.overflow + "px; " + result.localOverflow.join(", "));
            if (result.misses.length) failures.push(tag + ": text contrast " + JSON.stringify(result.misses.slice(0, 8)));
            lowest = Math.min(lowest, result.minimum);
            textPairs += result.checked;
            viewsChecked++;
            if (screenshots && coreViews.includes(view) && preset === "oxford" && [390, 1366].includes(width)) {
              if (width === 390 && ["reading", "listening", "workbench"].includes(view.name)) {
                await panel.evaluate((element) => element.scrollIntoView({ block: "center" }));
              }
              await page.screenshot({ path: join(screenshots, [view.name, scheme, width + "x" + height].join("-") + ".png") });
              images++;
            }
            if (!process.env.VERBA_WEB_ROOT && view.name === "spelling") {
              await panel.press("x");
              await page.locator("#vocab-typing-diff [data-difference]").first().waitFor();
              const feedback = await page.evaluate(inspectView, view.localScope);
              if (feedback.overflow > 1 || feedback.localOverflow.length || feedback.misses.length) {
                failures.push(tag + "/mistyped: " + JSON.stringify(feedback));
              }
              lowest = Math.min(lowest, feedback.minimum);
              textPairs += feedback.checked;
            }
          } catch (error) {
            failures.push(tag + ": " + error.message.split("\n")[0]);
          }
        }
        if (!process.env.VERBA_WEB_ROOT && [390, 1366].includes(width)) {
          try {
            errors.length = 0;
            await verifyKeyboard(page, base, width);
            assert.deepEqual(errors, []);
            keyboardChecks++;
          } catch (error) {
            failures.push(label + "/keyboard: " + error.message);
          }
        }
      } finally {
        await context.close();
      }
    }
    console.log(JSON.stringify({ viewsChecked, textPairs, lowestContrast: Number(lowest.toFixed(2)),
      images, keyboardChecks, failures: failures.length }));
    for (const failure of failures) console.error(failure);
    assert.equal(failures.length, 0, "visual audit failures");
  } finally {
    await browser?.close();
    if (site.listening) await new Promise((resolve) => site.close(resolve));
  }
}

module.exports = { serve, inspectView };
if (require.main === module) main().catch((error) => { console.error(error.message); process.exitCode = 1; });
