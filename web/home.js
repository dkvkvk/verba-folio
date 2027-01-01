// One address and one offline shell. The cover never opens or writes a study session.
(() => {
  "use strict";
  const root = document.documentElement;
  const shell = document.getElementById("study-shell");
  const home = root.hasAttribute("data-home");
  const theme = document.getElementById("folio-theme");
  const exp = window.VerbaExperience;
  const themeQuery = window.matchMedia("(prefers-color-scheme: dark)");

  function syncThemeButton() {
    const current = root.dataset.theme === "dark" ? "dark" : "light";
    theme.title = current === "dark" ? "切换到浅色" : "切换到深色";
    theme.setAttribute("aria-label", theme.title);
    exp.syncThemeColor();
  }

  function applyStoredAppearance() {
    const { preset, mode } = exp.readAppearance();
    root.dataset.preset = preset;
    root.dataset.themeMode = mode;
    root.dataset.theme = exp.resolveTheme(mode);
    syncThemeButton();
  }

  syncThemeButton();
  theme.onclick = () => {
    if (!home && typeof window.__verbaToggleTheme === "function") {
      window.__verbaToggleTheme();
      syncThemeButton();
      return;
    }
    const { preset } = exp.readAppearance();
    const next = root.dataset.theme === "dark" ? "light" : "dark";
    exp.writeAppearance(preset, next, true);
    root.dataset.preset = preset;
    root.dataset.themeMode = next;
    root.dataset.theme = next;
    syncThemeButton();
  };

  if (!home) {
    new MutationObserver(syncThemeButton).observe(root, { attributeFilter: ["data-theme", "data-preset", "data-account"] });
    // Reuse the original masthead, lettering and illustration for every account mode.
    const cover = document.getElementById("folio-home");
    const account = shell.content.getElementById("account-view").content;
    const brand = cover.querySelector(".folio-brand");
    brand.href = "?page=home";
    brand.title = "返回首页";
    shell.content.getElementById("quick-sync-btn").before(brand, theme);
    account.querySelector(".account-intro").prepend(cover.querySelector(".folio-kicker"));
    account.querySelector(".account-title").append(...cover.querySelector("#folio-title").childNodes);
    account.querySelector(".account-cover").append(cover.querySelector(".folio-fox"));
    cover.remove();
    // Classic script dependencies must run in source order, even on a cold cache.
    const scripts = [...shell.content.querySelectorAll("script[src]")];
    scripts.forEach(script => script.remove());
    shell.replaceWith(shell.content);
    VerbaInstallers.bind(document);
    // The main bundle may still be loading. The cover's exit must work independently.
    const waiting = root.hasAttribute("data-account") ? document.createElement("div") : null;
    let slow;
    function offerRetry(message) {
      clearTimeout(slow);
      if (!waiting?.isConnected) return;
      waiting.querySelector("[role=status]").textContent = message;
      waiting.querySelector("button").hidden = false;
    }
    if (waiting) {
      const back = document.getElementById("quick-sync-btn");
      back.textContent = "返回首页";
      back.onclick = () => location.replace("?page=home");
      waiting.className = "account-loading";
      waiting.innerHTML = '<p role="status">正在加载登录页…</p><button type="button" class="btn-secondary" hidden>重新加载</button>';
      waiting.querySelector("button").onclick = () => location.reload();
      document.getElementById("page-root").append(waiting);
      slow = setTimeout(() => offerRetry("加载时间较长，可以继续等待或重新加载。"), 8000);
    }
    for (const source of scripts) {
      const script = document.createElement("script");
      script.async = false;
      script.src = source.getAttribute("src");
      if (waiting) script.onerror = () => offerRetry("登录页加载失败，请检查网络后重试。");
      document.body.append(script);
    }
    return;
  }

  shell.remove();

  // Keep cover theme linked across tabs and system preference changes.
  themeQuery.addEventListener("change", () => {
    if (exp.readAppearance().mode === "system") applyStoredAppearance();
  });
  window.addEventListener("storage", (e) => {
    if (e.key === exp.APPEARANCE_KEY || e.key === exp.STATE_KEY || e.key === null) applyStoredAppearance();
  });
  window.addEventListener("pageshow", applyStoredAppearance);

  const start = document.querySelector(".folio-start");
  const accountStudy = document.querySelector("[data-account-study]");
  function resume() {
    const progressed = exp.hasRealStudyProgress();
    const href = progressed ? "?page=resume" : "?page=today";
    const label = progressed ? "继续学习" : "进入学习";
    start.href = href;
    start.querySelector("span").textContent = label;
    if (accountStudy) {
      accountStudy.href = href;
      accountStudy.textContent = label;
    }
  }
  resume();
  window.addEventListener("pageshow", resume);
  window.addEventListener("storage", (e) => {
    if (!e.key || e.key.startsWith(exp.STUDY_POSITION) ||
        ["verba_folio_web_state_v1", "verba-folio-exam-v1", "verba-folio-last-smart-round"].includes(e.key)) {
      resume();
    }
  });

  // Record cover origin so returning from login or study pops cleanly without duplicate home history.
  const homeRoot = document.getElementById("folio-home");
  homeRoot.addEventListener("click", (event) => {
    const link = event.target.closest("a[href^='?page=']");
    if (!link) return;
    exp.setNavOrigin("home", location.href);
  });

  // Real login state on the homepage with cross-tab consistency.
  const ADDRESS_KEY = "vf-remembered-service";
  const CONSENT_KEY = "vf-account-confirmed";
  const loginLink = document.getElementById("folio-login-link");
  const accountMenu = document.getElementById("folio-account-menu");
  const accountName = accountMenu?.querySelector(".folio-account-name");
  const logoutBtn = document.getElementById("folio-logout-btn");
  const channel = typeof window.BroadcastChannel === "function" ? new BroadcastChannel("vf-cloud-login") : null;
  let activeSession = null; // In-memory only: { origin, access, username }
  let checkingAuth = false;

  function readRememberedOrigin() {
    try {
      const raw = localStorage.getItem(ADDRESS_KEY) || "";
      if (!raw) return "";
      let parsed;
      try { parsed = JSON.parse(raw); } catch { return raw.startsWith("http") ? raw : ""; }
      return typeof parsed?.origin === "string" ? parsed.origin : "";
    } catch { return ""; }
  }

  function renderAccountState(signedIn, username = "") {
    if (!loginLink || !accountMenu) return;
    loginLink.hidden = signedIn;
    accountMenu.hidden = !signedIn;
    if (!signedIn) accountMenu.open = false;
    if (accountName) accountName.textContent = username || "我的账号";
  }

  async function verifySession(force = false) {
    const origin = readRememberedOrigin();
    if (!origin) {
      activeSession = null;
      renderAccountState(false);
      return;
    }
    renderAccountState(true, activeSession?.origin === origin ? activeSession.username : "");
    if (!navigator.onLine || checkingAuth) return;
    if (!force && activeSession?.origin === origin && activeSession.access) return;
    checkingAuth = true;
    const base = origin + "/v1";
    const lockName = "vf-session:" + base;
    const refreshTask = async () => {
      if (readRememberedOrigin() !== origin) return;
      const pendingKey = "vf-pending-refresh:" + base;
      let nonce = "";
      try {
        const prev = localStorage.getItem(pendingKey);
        nonce = /^[a-f0-9]{32}$/.test(prev || "") ? prev : crypto.randomUUID().replaceAll("-", "");
        localStorage.setItem(pendingKey, nonce);
      } catch {}
      const headers = { "Content-Type": "application/json", "X-Verba-Web": "1" };
      if (nonce) headers["Idempotency-Key"] = nonce;
      const res = await fetch(base + "/session/browser", {
        method: "POST", headers, body: "{}", credentials: "include",
        referrerPolicy: "no-referrer", cache: "no-store", redirect: "error",
      });
      if (res.status === 200) {
        const data = await res.json();
        try {
          if (!nonce || localStorage.getItem(pendingKey) === nonce) localStorage.removeItem(pendingKey);
        } catch {}
        if (readRememberedOrigin() !== origin) return;
        activeSession = { origin, access: data.access || "", username: data.username || "" };
        renderAccountState(true, activeSession.username);
      } else if (res.status === 401) {
        try {
          if (!nonce || localStorage.getItem(pendingKey) === nonce) localStorage.removeItem(pendingKey);
          localStorage.removeItem(ADDRESS_KEY);
          localStorage.removeItem(CONSENT_KEY);
        } catch {}
        activeSession = null;
        renderAccountState(false);
        channel?.postMessage({ epoch: "", changed: false, remembered: false });
      }
    };
    try {
      await (navigator.locks ? navigator.locks.request(lockName, refreshTask) : refreshTask());
    } catch {
      // Offline or transient network error: keep remembered entry without clearing local data.
    } finally {
      checkingAuth = false;
    }
  }

  if (logoutBtn) {
    logoutBtn.onclick = async () => {
      logoutBtn.disabled = true;
      const origin = activeSession?.origin || readRememberedOrigin();
      const access = activeSession?.access || "";
      activeSession = null;
      try {
        localStorage.removeItem(ADDRESS_KEY);
        localStorage.removeItem(CONSENT_KEY);
      } catch {}
      renderAccountState(false);
      channel?.postMessage({ epoch: "", changed: false, remembered: false });
      if (origin && navigator.onLine) {
        const base = origin + "/v1";
        const revokeTask = async () => {
          let token = access;
          if (!token) {
            const res = await fetch(base + "/session/browser", {
              method: "POST",
              headers: { "Content-Type": "application/json", "X-Verba-Web": "1" },
              body: "{}", credentials: "include", referrerPolicy: "no-referrer", cache: "no-store",
            });
            if (res.ok) token = (await res.json())?.access || "";
          }
          if (token) {
            await fetch(base + "/session", {
              method: "DELETE",
              headers: { "Authorization": "Bearer " + token, "X-Verba-Web": "1" },
              credentials: "include", referrerPolicy: "no-referrer", cache: "no-store",
            });
          }
        };
        try {
          await (navigator.locks ? navigator.locks.request("vf-session:" + base, revokeTask) : revokeTask());
        } catch {}
      }
      logoutBtn.disabled = false;
    };
  }

  if (accountMenu) {
    document.addEventListener("pointerdown", (event) => {
      if (accountMenu.open && !accountMenu.contains(event.target)) accountMenu.open = false;
    });
    accountMenu.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && accountMenu.open) {
        accountMenu.open = false;
        accountMenu.querySelector("summary")?.focus();
      }
    });
  }

  if (channel) {
    channel.onmessage = ({ data }) => {
      if (!data?.changed) {
        activeSession = null;
        renderAccountState(false);
      } else if (data.remembered) {
        if (data.username) {
          const origin = readRememberedOrigin();
          if (origin) activeSession = { origin, access: "", username: data.username };
          renderAccountState(true, data.username);
        } else {
          verifySession(true);
        }
      }
    };
  }
  window.addEventListener("storage", (event) => {
    if (event.key === ADDRESS_KEY || event.key === null) verifySession(true);
  });
  window.addEventListener("pageshow", () => verifySession(false));
  window.addEventListener("online", () => verifySession(false));
  verifySession(false);

  VerbaInstallers.bind(document);
  VerbaExperience.bindUpdates();
})();
