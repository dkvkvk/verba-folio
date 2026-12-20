// SPA navigation, page lifecycle and contextual guides.
(function (root) {
  "use strict";

  function create({ state, saveState, renderers, clearPageClock, allPapersForExam,
                    leaveVocab, leaveWorkbench, applyZen }) {
    function navigate(page) {
      const changed = state.page !== page;
      if (state.page === "vocab" && page !== "vocab") leaveVocab();
      if (state.page === "workbench" && page !== "workbench") leaveWorkbench();
      state.page = page;
      saveState();
      document.querySelectorAll(".nav-item").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.page === page);
      });
      const mobileBucket = page === "studio" ? "workbench"
        : page === "analytics" ? "mistakes"
        : (page === "sync" || page === "plugins" || page === "assistant" || String(page).startsWith("plugin:")) ? "settings"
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
      const examSelect = document.getElementById("exam-select");
      if (examSelect && examSelect.value !== exam) examSelect.value = exam;
      const candidate = allPapersForExam()[0];
      if (candidate) state.activePaperKey = candidate.paper_key;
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
      }
      return requested;
    }

    return { navigate, setExam, renderPage, openWelcomeGuide, openSyncHelp, setSidebar, requestedRoute };
  }

  root.VerbaAppRouter = { create };
})(window);
