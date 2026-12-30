// One address and one offline shell. The cover never opens or writes a study session.
(() => {
  "use strict";
  const root = document.documentElement;
  const shell = document.getElementById("study-shell");
  if (!root.hasAttribute("data-home")) {
    document.getElementById("folio-home").remove();
    // Classic script dependencies must run in source order, even on a cold cache.
    const scripts = [...shell.content.querySelectorAll("script[src]")];
    scripts.forEach(script => script.remove());
    shell.replaceWith(shell.content);
    VerbaInstallers.bind(document);
    for (const source of scripts) {
      const script = document.createElement("script");
      script.async = false;
      script.src = source.getAttribute("src");
      document.body.append(script);
    }
    return;
  }

  shell.remove();
  const start = document.querySelector(".folio-start");
  function resume() {
    let saved = false;
    try { saved = !!localStorage.getItem("verba_folio_web_state_v1"); } catch {}
    start.href = saved ? "?page=resume" : "?page=today";
    start.querySelector("span").textContent = saved ? "继续学习" : "进入学习";
  }
  resume();
  window.addEventListener("pageshow", resume);
  window.addEventListener("storage", e => { if (e.key === "verba_folio_web_state_v1") resume(); });
  const theme = document.getElementById("folio-theme");
  function paint(mode) {
    root.dataset.theme = mode;
    document.querySelector('meta[name="theme-color"]').content = getComputedStyle(root).backgroundColor;
    theme.title = mode === "light" ? "切换到深色" : "切换到浅色";
    theme.setAttribute("aria-label", theme.title);
  }
  paint(root.dataset.theme);
  theme.onclick = () => {
    paint(root.dataset.theme === "light" ? "dark" : "light");
    // A cover preference must never overwrite the synced reading theme.
    try { localStorage.setItem("verba_folio_cover_theme", root.dataset.theme); } catch {}
  };
  if (VerbaInstallers.isIOS) {
    const note = document.querySelector(".folio-platform");
    note.hidden = false;
    note.textContent = "APK 仅适用于安卓。iPhone 和 iPad 可直接进入网页版学习。";
  }
  VerbaInstallers.bind(document);
  VerbaExperience.bindUpdates();
})();
