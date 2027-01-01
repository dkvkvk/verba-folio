// SPA navigation, page lifecycle, URL sync, refresh retention and contextual guides.
(function (root) {
  "use strict";

  function create({ state, saveState, shouldPersist = () => true, onNavigate, renderers, clearPageClock, allPapersForExam,
                    leaveVocab, leaveWorkbench, applyZen, workbench, viewHooks = {} }) {
    // Only store an opaque index in browser history. Never put study data, searches or drafts in URLs.
    const entries = [];
    let index = -1;
    let restoring = false;
    const browser = typeof window !== "undefined" && window.history;
    const exp = window.VerbaExperience;
    const session = Date.now();
    let overlay = null;

    // A modal opened on the first study route otherwise has nothing to pop
    // before the cover (or another document). The extra entry contains no data.
    function holdDialog(dialog) {
      if (!browser || index < 0 || overlay || !dialog.open) return;
      const marker = { folio: session, index, overlay: true };
      try { browser.pushState(marker, ""); } catch { return; }
      overlay = dialog;
      dialog.addEventListener("close", () => {
        if (overlay !== dialog) return;
        overlay = null;
        if (browser.state?.folio === session && browser.state.overlay && browser.state.index === index) browser.back();
      }, { once: true });
    }

    const navOrigin = exp?.consumeNavOrigin?.() || null;
    const navEntry = typeof performance !== "undefined" && performance.getEntriesByType?.("navigation")?.[0];
    const isReload = navEntry?.type === "reload";
    const priorView = isReload ? exp?.readViewState?.() : null;

    let cameFromHome = navOrigin?.from === "home";
    if (!cameFromHome && !isReload && typeof document !== "undefined" && document.referrer) {
      try {
        const ref = new URL(document.referrer);
        if (ref.origin === window.location.origin && ref.pathname === window.location.pathname) {
          const refPage = ref.searchParams.get("page") || ref.hash.slice(1);
          if (!refPage || refPage === "home" || refPage === "directory") cameFromHome = true;
        }
      } catch {}
    }

    // Track which study page opened login so returning works consistently, even after reload.
    let studyReturnPage = (navOrigin?.from === "study" && navOrigin.detail)
      || (priorView?.page === "login" && priorView?.studyReturn) || "";

    function isKnownPage(page) {
      if (typeof page !== "string") return false;
      if (page !== "plugin" && Object.hasOwn(renderers, page)) return true;
      return /^plugin:[a-z0-9-]+$/.test(page) && Boolean(renderers.plugin);
    }

    function urlForPage(page) {
      if (!isKnownPage(page)) return undefined;
      return "?page=" + encodeURIComponent(page);
    }

    // A direct login document belongs to the cover. In-app accounts retain the study route beneath them.
    const coverAccount = () => state.page === "login" && index <= 0 && !studyReturnPage;

    function homeFallbackUrl() {
      const installed = typeof matchMedia === "function"
        && (matchMedia("(display-mode: standalone)").matches || navigator.standalone);
      return installed || !navigator.onLine ? "?page=home" : "./";
    }

    function persistViewSnapshot() {
      if (!exp?.writeViewState) return;
      try {
        exp.writeViewState({
          page: state.page,
          scrollY: typeof window !== "undefined" ? window.scrollY : 0,
          studyReturn: state.page === "login" ? studyReturnPage : "",
          workbench: viewHooks.snapshotWorkbench?.() || null,
          mistakes: viewHooks.snapshotMistakes?.() || null,
          vocab: viewHooks.snapshotVocab?.() || null,
          studio: viewHooks.snapshotStudio?.() || null,
        });
      } catch {}
    }

    function restoreReloadState(page) {
      if (!priorView || priorView.page !== page) return false;
      if (page === "workbench" && priorView.workbench) viewHooks.restoreWorkbench?.(priorView.workbench);
      if (page === "mistakes" && priorView.mistakes) viewHooks.restoreMistakes?.(priorView.mistakes);
      if (page === "vocab" && priorView.vocab) viewHooks.restoreVocab?.(priorView.vocab);
      if (page === "studio" && priorView.studio) viewHooks.restoreStudio?.(priorView.studio);
      return true;
    }

    function restoreReloadScroll(page) {
      if (!priorView || priorView.page !== page || typeof window === "undefined") return;
      const y = Number(priorView.scrollY || 0);
      if (y > 0) requestAnimationFrame(() => window.scrollTo({ top: y, behavior: "instant" }));
    }

    function remember() {
      if (index < 0 || restoring) return;
      entries[index].y = window.scrollY;
    }

    function rememberFilters() {
      if (entries[index]?.route?.library) entries[index].filters = workbench.libraryFilters();
    }

    function recordRoute() {
      if (!browser || restoring || document.body.hasAttribute("data-in-exam")) return;
      const route = state.page === "workbench" ? workbench.route() : null;
      const key = JSON.stringify([state.page, route]);
      if (entries[index]?.key === key) return;
      remember();
      rememberFilters();
      const next = index + 1;
      try {
        const url = urlForPage(state.page);
        browser[next ? "pushState" : "replaceState"]({ folio: session, index: next }, "", url);
        browser.scrollRestoration = "manual";
      } catch { return; } // sandboxed or file previews may disallow history changes
      entries.splice(next, entries.length, { page: state.page, route, key, y: 0 });
      index = next;
      persistViewSnapshot();
    }

    function goHome() {
      persistViewSnapshot();
      if (cameFromHome && browser && browser.length > index + 1) {
        browser.go(-(index + 1));
        return;
      }
      window.location.replace(homeFallbackUrl());
    }

    function goBack(fallback = "today", destination) {
      if (destination === "library") {
        for (let i = index - 1; i >= 0 && entries[i].page === "workbench"; i--) {
          if (entries[i].route?.library) {
            browser.go(i - index);
            return true;
          }
        }
        return false;
      }
      if (state.page === "login" && coverAccount()) {
        goHome();
        return;
      }
      if (index > 0) {
        browser.back();
        return;
      }
      if (state.page === "login" && studyReturnPage && isKnownPage(studyReturnPage)) {
        const target = studyReturnPage;
        studyReturnPage = "";
        navigate(target);
        return;
      }
      navigate(fallback);
    }

    if (browser) {
      window.addEventListener("scroll", remember, { passive: true });
      window.addEventListener("pagehide", persistViewSnapshot);
      document.addEventListener("visibilitychange", () => { if (document.hidden) persistViewSnapshot(); });
      window.addEventListener("popstate", (event) => {
        const target = event.state;
        if (overlay && target?.folio === session && target.index === index && !target.overlay) {
          const dialog = overlay;
          overlay = null;
          if (dialog.open) dialog.close();
          return;
        }
        if (target?.folio !== session || !entries[target.index] || target.index === index) return;
        const dialog = document.querySelector("dialog[open]");
        if (dialog || document.body.hasAttribute("data-in-exam") || document.querySelector("#sidebar.open")) {
          browser.go(index - target.index);
          if (!dialog) setSidebar(false);
          else if (dialog.requestClose) dialog.requestClose();
          else dialog.close();
          return;
        }
        rememberFilters();
        index = target.index;
        const entry = entries[index];
        restoring = true;
        try {
          if (entry.route) workbench.restoreRoute(entry.route, entry.filters);
          navigate(entry.page);
          window.scrollTo({ top: entry.y, behavior: "instant" });
        } finally { restoring = false; }
      });
    }

    function navigate(page) {
      const previous = state.page;
      const changed = previous !== page;
      if (page === "login" && previous && previous !== "login" && index >= 0) {
        studyReturnPage = previous;
      } else if (page !== "login") {
        studyReturnPage = "";
      }
      if (previous === "vocab" && page !== "vocab") leaveVocab();
      if (previous === "workbench" && page !== "workbench") leaveWorkbench();
      state.page = page;
      recordRoute();
      if (shouldPersist(page)) saveState();
      else onNavigate?.(page);
      document.querySelectorAll(".nav-item").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.page === page);
      });
      document.getElementById("sidebar-account")?.classList.toggle("active", page === "login");
      const mobileBucket = page === "studio" ? "workbench"
        : page === "analytics" ? "mistakes"
        : (page === "sync" || page === "login" || page === "plugins" || page === "assistant" || String(page).startsWith("plugin:")) ? "settings"
        : page;
      document.querySelectorAll(".mobile-nav-item").forEach((btn) => {
        const on = btn.dataset.mobilePage === mobileBucket;
        btn.classList.toggle("active", on);
        if (on) btn.setAttribute("aria-current", "page");
        else btn.removeAttribute("aria-current");
      });
      if (document.body) {
        if (page === "studio") document.body.dataset.mobileFocus = "true";
        else if (page !== "workbench" && page !== "vocab") delete document.body.dataset.mobileFocus;
      }
      setSidebar(false);
      renderPage(changed);
      if (changed && typeof window !== "undefined" && window.scrollTo) {
        window.scrollTo({ top: 0, behavior: "instant" });
      }
    }

    function setExam(exam) {
      state.exam = exam;
      workbench.selectExam();
      const examSelect = document.getElementById("exam-select");
      if (examSelect && examSelect.value !== exam) examSelect.value = exam;
      const candidate = allPapersForExam()[0];
      if (candidate) state.activePaperKey = candidate.paper_key;
      if (state.page === "workbench") recordRoute();
      saveState();
      renderPage();
    }

    function guideContext() {
      return {
        getExam: () => state.exam,
        setExam,
        navigate,
        markSeen: () => {
          if (window.VerbaGuide) {
            state.onboardingVersion = window.VerbaGuide.GUIDE_VERSION;
            saveState();
          }
        },
      };
    }

    function openWelcomeGuide() {
      if (window.VerbaGuide) window.VerbaGuide.openWelcomeGuide(guideContext());
    }

    function openSyncHelp(topic = "overview") {
      if (window.VerbaGuide) window.VerbaGuide.openSyncHelp(guideContext(), topic);
    }

    function renderPage(animate = false) {
      if (document.body?.hasAttribute?.("data-in-exam")) return;
      document.documentElement?.toggleAttribute?.("data-account", coverAccount());
      document.documentElement?.toggleAttribute?.("data-study-account", state.page === "login" && !coverAccount());
      window.Writing?.stop();
      clearPageClock();
      const root = document.getElementById("page-root");
      root.onpointerup = root.ondblclick = root.onkeydown = root.scanSelection = null;
      if (typeof state.page === "string" && state.page.startsWith("plugin:") && renderers.plugin) {
        renderers.plugin(root, state.page.slice("plugin:".length));
      } else {
        (renderers[state.page] || renderers.today)(root);
      }
      if (animate && root.classList) {
        root.classList.remove("page-enter");
        void root.offsetWidth;
        root.classList.add("page-enter");
      }
      applyZen();
      exp?.syncThemeColor?.();
    }

    function setSidebar(open) {
      const sidebar = document.getElementById("sidebar");
      const toggle = document.getElementById("menu-toggle");
      const backdrop = document.getElementById("sidebar-backdrop");
      const focusedInSidebar = sidebar.contains(document.activeElement);
      sidebar.classList.toggle("open", open);
      document.body?.classList.toggle("sidebar-drawer-open", open);
      if (backdrop) backdrop.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
      if (open) sidebar.querySelector(".nav-item.active, .nav-item[aria-current='page']")?.focus();
      else if (focusedInSidebar && toggle.getClientRects().length) toggle.focus({ preventScroll: true });
    }

    function requestedRoute(location) {
      const requested = new URLSearchParams(location.search).get("page") || location.hash.replace(/^#/, "");
      if (isKnownPage(requested)) {
        state.page = requested;
      } else if (state.page === "login" || !isKnownPage(state.page)) {
        state.page = "today";
      }
      return requested;
    }

    return {
      navigate, recordRoute, goBack, goHome, holdDialog, coverAccount, setExam, renderPage,
      openWelcomeGuide, openSyncHelp, setSidebar, requestedRoute,
      restoreReloadState, restoreReloadScroll, persistViewSnapshot,
    };
  }

  root.VerbaAppRouter = { create };
})(window);
