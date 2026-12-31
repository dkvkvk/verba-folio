// Shared dialog focus, reading controls, appearance linkage, progress detection and service worker lifecycle.
(function (root) {
  "use strict";

  const scales = { compact: "紧凑", normal: "标准", large: "舒阔" };
  const APPEARANCE_KEY = "verba_folio_appearance_v1";
  const LEGACY_COVER_THEME_KEY = "verba_folio_cover_theme";
  const STATE_KEY = "verba_folio_web_state_v1";
  const NAV_ORIGIN_KEY = "verba_folio_nav_origin_v1";
  const VIEW_STATE_KEY = "verba_folio_view_state_v1";
  const PRESETS = ["oxford", "modern", "notebook"];
  const MODES = ["system", "light", "dark"];

  function readAppearance() {
    let preset = "";
    let mode = "";
    try {
      const compact = localStorage.getItem(APPEARANCE_KEY);
      if (compact) [preset, mode] = compact.split(":");
    } catch {}
    if (!PRESETS.includes(preset) || !MODES.includes(mode)) {
      try {
        const saved = JSON.parse(localStorage.getItem(STATE_KEY) || "null");
        if (!PRESETS.includes(preset) && PRESETS.includes(saved?.preset)) preset = saved.preset;
        const savedMode = saved?.snapshot?.vocab_study?.settings?.theme_mode?.value ?? (saved?.dark ? "dark" : "");
        if (!MODES.includes(mode) && MODES.includes(savedMode)) mode = savedMode;
      } catch {}
    }
    if (!MODES.includes(mode)) {
      try {
        const legacy = localStorage.getItem(LEGACY_COVER_THEME_KEY);
        if (legacy === "light" || legacy === "dark") mode = legacy;
      } catch {}
    }
    return {
      preset: PRESETS.includes(preset) ? preset : "oxford",
      mode: MODES.includes(mode) ? mode : "system",
    };
  }

  function resolveTheme(mode) {
    if (mode === "light" || mode === "dark") return mode;
    return root.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }

  function writeAppearance(preset, mode, syncStoredState = false) {
    const cleanPreset = PRESETS.includes(preset) ? preset : "oxford";
    const cleanMode = MODES.includes(mode) ? mode : "system";
    const compact = cleanPreset + ":" + cleanMode;
    try {
      if (localStorage.getItem(APPEARANCE_KEY) !== compact) localStorage.setItem(APPEARANCE_KEY, compact);
      if (localStorage.getItem(LEGACY_COVER_THEME_KEY) !== null) localStorage.removeItem(LEGACY_COVER_THEME_KEY);
      if (syncStoredState) {
        const raw = localStorage.getItem(STATE_KEY);
        if (raw) {
          const saved = JSON.parse(raw);
          if (saved && typeof saved === "object" && !Array.isArray(saved)) {
            saved.preset = cleanPreset;
            saved.dark = false;
            saved.snapshot ||= {};
            saved.snapshot.vocab_study ||= { settings: {}, book_progress: {}, daily_stats: {}, cleared: {} };
            saved.snapshot.vocab_study.settings ||= {};
            const prev = Number(saved.snapshot.vocab_study.settings.theme_mode?.at || 0);
            saved.snapshot.vocab_study.settings.theme_mode = {
              value: cleanMode,
              at: Math.max(Date.now() / 1000, prev + 0.001),
            };
            localStorage.setItem(STATE_KEY, JSON.stringify(saved));
          }
        }
      }
    } catch {}
    return { preset: cleanPreset, mode: cleanMode, theme: resolveTheme(cleanMode) };
  }

  function syncThemeColor() {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) return;
    const styles = getComputedStyle(document.documentElement);
    const homeOrAccount = document.documentElement.hasAttribute("data-home")
      || document.documentElement.hasAttribute("data-account");
    const color = styles.getPropertyValue(homeOrAccount ? "--paper" : "--bg").trim()
      || styles.getPropertyValue("--bg").trim();
    if (color) meta.content = color;
  }

  // Per-device navigation only. Keep answers, drafts and audio out of this index.
  const STUDY_POSITION = "verba-folio-position-v1:";
  function positionValue(value) {
    const validId = id => typeof id === "string" && id.length > 0 && id.length <= 512;
    if (!value || !validId(value.key)) return null;
    const {kind, key, uid, seconds} = value;
    if (kind === "listening" && Number.isFinite(seconds) && seconds >= 0 && seconds < 86400)
      return {kind, key, seconds:Math.floor(seconds * 10) / 10};
    if (!validId(uid)) return null;
    if (kind === "writing") return {kind, key, uid};
    if (kind === "question") return {kind, key, uid, number:/^\d{1,4}$/.test(value.number) ? String(value.number) : ""};
    return null;
  }
  function studyPosition(exam) {
    try { return positionValue(JSON.parse(localStorage.getItem(STUDY_POSITION + exam))); }
    catch { return null; }
  }
  function rememberPosition(exam, entry) {
    if (!["cet4", "cet6", "kaoyan"].includes(exam)) return;
    const value = positionValue(entry);
    if (!value) return;
    try {
      const key = STUDY_POSITION + exam, text = JSON.stringify(value);
      if (localStorage.getItem(key) !== text) localStorage.setItem(key, text);
    } catch { /* Navigation must work with storage disabled. */ }
  }
  function hasRealStudyProgress() {
    try {
      if (localStorage.getItem("verba-folio-exam-v1")) return true;
      if (localStorage.getItem("verba-folio-last-smart-round")) return true;
      const raw = localStorage.getItem(STATE_KEY);
      if (!raw) return false;
      const saved = JSON.parse(raw);
      if (!saved || typeof saved !== "object") return false;
      const rec = saved.webRecords || {};
      const position = studyPosition(saved.exam);
      if (position && position.kind !== "writing") return true;
      if (Array.isArray(rec.attempts) && rec.attempts.length > 0) return true;
      if (Array.isArray(rec.examSims) && rec.examSims.length > 0) return true;
      if (Array.isArray(rec.mastery) && rec.mastery.length > 0) return true;
      if (Array.isArray(rec.bookmarks) && rec.bookmarks.some((r) => r && !r.deleted)) return true;
      if (Array.isArray(rec.highlights) && rec.highlights.some((r) => r && !r.deleted)) return true;
      if (Array.isArray(rec.notes) && rec.notes.some((r) => r && !r.deleted && String(r.note || r.text || "").trim())) return true;
      if (Array.isArray(rec.compositions) && rec.compositions.some((r) =>
        r && (String(r.draft || "").trim() || r.completed_at || r.selfScore != null))) return true;
      if (rec.mistakeTags && typeof rec.mistakeTags === "object"
        && Object.values(rec.mistakeTags).some((r) => r && !r.deleted && ((r.tags && r.tags.length) || String(r.note || "").trim()))) return true;
      if (Array.isArray(saved.customPapers) && saved.customPapers.length > 0) return true;
      const snap = saved.snapshot || {};
      if (Array.isArray(snap.study?.sessions) && snap.study.sessions.length > 0) return true;
      if (Array.isArray(snap.study?.wrong_book) && snap.study.wrong_book.length > 0) return true;
      if (Array.isArray(snap.vocabulary) && snap.vocabulary.some((c) =>
        c && !c.deleted && (Number(c.reviewed_at || 0) > 0 || Number(c.stage || 0) > 0 || Number(c.added_at || 0) > 0))) return true;
      const vs = snap.vocab_study || {};
      if (vs.daily_stats && Object.keys(vs.daily_stats).length > 0) return true;
      if (vs.book_progress && Object.values(vs.book_progress).some((b) =>
        b && ((Number(b.chapter || 1) > 1) || Number(b.words || 0) > 0 || (Array.isArray(b.completed) && b.completed.length > 0)))) return true;
      return false;
    } catch {
      return false;
    }
  }

  function setNavOrigin(from, detail = "") {
    try {
      sessionStorage.setItem(NAV_ORIGIN_KEY, JSON.stringify({ from, detail, at: Date.now() }));
    } catch {}
  }

  function peekNavOrigin() {
    try {
      const raw = sessionStorage.getItem(NAV_ORIGIN_KEY);
      if (!raw) return null;
      const data = JSON.parse(raw);
      return data && typeof data === "object" ? data : null;
    } catch { return null; }
  }

  function consumeNavOrigin() {
    const data = peekNavOrigin();
    try { sessionStorage.removeItem(NAV_ORIGIN_KEY); } catch {}
    return data;
  }

  function readViewState() {
    try {
      const raw = sessionStorage.getItem(VIEW_STATE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch { return null; }
  }

  function writeViewState(value) {
    try {
      if (value) sessionStorage.setItem(VIEW_STATE_KEY, JSON.stringify(value));
      else sessionStorage.removeItem(VIEW_STATE_KEY);
    } catch {}
  }

  function readingPicker(value, id) {
    return `<select id="${id}" data-reading-scale class="select-control" aria-label="阅读字号">
      ${Object.entries(scales).map(([key, name]) => `<option value="${key}" ${value === key ? "selected" : ""}>${name}</option>`).join("")}
    </select>`;
  }

  function openDialog(dialog, first, trigger = document.activeElement, fallback) {
    if (dialog.open) return;
    dialog.addEventListener("close", () => {
      const destination = trigger?.isConnected && trigger.getClientRects().length ? trigger
        : (typeof fallback === "function" ? fallback() : fallback);
      destination?.focus({ preventScroll: true });
    }, { once: true });
    dialog.showModal();
    dialog.querySelector(first)?.focus({ preventScroll: true });
  }

  function ask({ title, message, label, details, confirmLabel = "确认", trigger = document.activeElement }) {
    if (document.querySelector("dialog[open]")) return Promise.resolve(null);
    const dialog = document.createElement("dialog");
    dialog.className = "quick-dialog";
    dialog.setAttribute("aria-label", title);
    dialog.innerHTML = `
      <form class="highlight-editor-form" method="dialog">
        <h2 class="card-title"></h2><p></p>
        <label><span></span><input class="input-control" type="password" maxlength="1024" required></label>
        <div class="row"><button type="button" class="btn-quiet">取消</button><button class="btn-primary"></button></div>
      </form>`;
    dialog.querySelector("h2").textContent = title;
    dialog.querySelector("p").textContent = message;
    if (details) {
      dialog.classList.add("merge-preview");
      const list = document.createElement("dl");
      list.className = "merge-details";
      for (const [field, value] of details) {
        const term = document.createElement("dt"), count = document.createElement("dd");
        term.textContent = field;
        count.textContent = value;
        list.append(term, count);
      }
      dialog.querySelector("p").after(list);
    }
    dialog.querySelector("label").hidden = !label;
    dialog.querySelector("label span").textContent = label || "";
    const input = dialog.querySelector("input");
    input.disabled = !label;
    dialog.querySelector(".btn-primary").textContent = confirmLabel;
    dialog.querySelector(".btn-quiet").onclick = () => dialog.close();
    document.body.append(dialog);
    return new Promise((resolve) => {
      let answer = null;
      dialog.querySelector("form").onsubmit = () => { answer = label ? input.value : true; };
      dialog.addEventListener("close", () => {
        dialog.remove();
        resolve(answer);
      }, { once: true });
      openDialog(dialog, label ? "input" : ".btn-quiet", trigger);
    });
  }

  function bindUpdates(worker = navigator.serviceWorker, canRefresh = () => true) {
    if (!worker) return;
    const bar = document.getElementById("update-notice");
    const message = bar.querySelector("span");
    const initialMessage = message.textContent;
    const busyMessage = "请先结束作答或专注计时，确认草稿已保存，再返回首页更新。";
    let requested = false;
    worker.addEventListener("controllerchange", () => {
      if (!requested) return;
      requested = false;
      // A timer or draft may have started while the worker checked the other tabs.
      if (canRefresh()) root.location.reload();
      else message.textContent = busyMessage;
    });
    worker.addEventListener("message", event => {
      if (event.data === "update-other-tabs") {
        requested = false;
        message.textContent = "其他研习标签页仍在使用。请先完成练习并关闭其他标签页。";
      }
    });
    bar.querySelector("[data-dismiss]").onclick = () => { bar.hidden = true; };
    const revision = root.VerbaAssetsConfig?.shellRevision;
    const script = /^[a-f0-9]{64}$/.test(revision) ? "./sw.js?vf=" + revision : "./sw.js";
    worker.register(script, { updateViaCache: "none" }).then(registration => {
      let announced;
      const show = () => {
        if (!worker.controller || !registration.waiting || announced === registration.waiting) return;
        announced = registration.waiting;
        message.textContent = initialMessage;
        bar.hidden = false;
      };
      function observe() { registration.installing?.addEventListener("statechange", show); }
      show();
      observe();
      registration.addEventListener("updatefound", observe);
      bar.querySelector("[data-refresh]").onclick = () => {
        if (!canRefresh()) { message.textContent = busyMessage; return; }
        if (requested) return;
        if (!registration.waiting) { root.location.reload(); return; }
        requested = true;
        registration.waiting.postMessage("activate-when-alone");
      };
    }).catch((error) => console.warn("离线功能暂不可用。", error));
  }

  function bindPrint(prepare, finish) {
    let opened = [];
    root.addEventListener("beforeprint", () => {
      prepare?.();
      opened = [...document.querySelectorAll("#objective-workbench details:not([open])")];
      opened.forEach((node) => { node.open = true; });
    });
    root.addEventListener("afterprint", () => {
      opened.forEach((node) => { node.open = false; });
      opened = [];
      finish?.();
    });
  }

  root.VerbaExperience = {
    APPEARANCE_KEY, STATE_KEY, STUDY_POSITION, rememberPosition, studyPosition,
    readAppearance, writeAppearance, resolveTheme, syncThemeColor,
    hasRealStudyProgress, setNavOrigin, peekNavOrigin, consumeNavOrigin,
    readViewState, writeViewState,
    readingPicker, openDialog, ask, bindUpdates, bindPrint,
  };
})(window);
