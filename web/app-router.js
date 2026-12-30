// SPA navigation, page lifecycle and contextual guides.
(function (root) {
  "use strict";

  function create({ state, saveState, renderers, clearPageClock, allPapersForExam,
                    leaveVocab, leaveWorkbench, applyZen, workbench }) {
    // Only store an opaque index in browser history. Never put study data, searches or drafts in URLs.
    const entries = [];
    let index = -1;
    let restoring = false;
    const browser = typeof window !== "undefined" && window.history;
    const session = Date.now();
    // A direct login document belongs to the cover. In-app accounts retain the study route beneath them.
    const coverAccount = () => state.page === "login" && index <= 0;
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
        const leavingCover = next === 1 && entries[0].page === "login";
        const url = leavingCover ? "?page=resume" : undefined;
        browser[next ? "pushState" : "replaceState"]({ folio: session, index: next }, "", url);
        browser.scrollRestoration = "manual";
      } catch { return; } // sandboxed or file previews may disallow history changes
      entries.splice(next, entries.length, { page: state.page, route, key, y: 0 });
      index = next;
    }
    function goBack(fallback, destination) {
      if (destination === "library") {
        for (let i = index - 1; i >= 0 && entries[i].page === "workbench"; i--) {
          if (entries[i].route?.library) {
            browser.go(i - index);
            return true;
          }
        }
        return false;
      }
      if (index > 0) browser.back();
      else navigate(fallback);
    }
    if (browser) {
      window.addEventListener("scroll", remember, { passive: true });
      window.addEventListener("popstate", event => {
        const target = event.state;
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
      const changed = state.page !== page;
      if (state.page === "vocab" && page !== "vocab") leaveVocab();
      if (state.page === "workbench" && page !== "workbench") leaveWorkbench();
      state.page = page;
      recordRoute();
      saveState();
      document.querySelectorAll(".nav-item").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.page === page);
      });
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
    }

    function setSidebar(open) {
      const sidebar = document.getElementById("sidebar");
      const toggle = document.getElementById("menu-toggle");
      const focusedInSidebar = sidebar.contains(document.activeElement);
      sidebar.classList.toggle("open", open);
      toggle.setAttribute("aria-expanded", String(open));
      if (open) sidebar.querySelector(".nav-item.active, .nav-item[aria-current='page']")?.focus();
      else if (focusedInSidebar && toggle.getClientRects().length) toggle.focus({ preventScroll: true });
    }

    function requestedRoute(location) {
      const requested = new URLSearchParams(location.search).get("page") || location.hash.replace(/^#/, "");
      if (Object.hasOwn(renderers, requested) || (requested.startsWith("plugin:") && renderers.plugin)) {
        state.page = requested;
      } else if (state.page === "login") {
        state.page = "today";
      }
      return requested;
    }

    return { navigate, recordRoute, goBack, coverAccount, setExam, renderPage, openWelcomeGuide, openSyncHelp, setSidebar, requestedRoute };
  }

  root.VerbaAppRouter = { create };
})(window);
