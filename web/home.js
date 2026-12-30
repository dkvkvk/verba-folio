// One address and one offline shell. The cover never opens or writes a study session.
(() => {
  "use strict";
  const root = document.documentElement;
  const shell = document.getElementById("study-shell");
  const home = root.hasAttribute("data-home");
  const theme = document.getElementById("folio-theme");
  // The account view follows the cover without changing the synced reading theme.
  const preference = home ? "theme" : "accountTheme";
  function syncTheme() {
    const current = root.dataset[preference] || root.dataset.theme;
    theme.title = current === "dark" ? "切换到浅色" : "切换到深色";
    theme.setAttribute("aria-label", theme.title);
    const styles = getComputedStyle(root);
    document.querySelector('meta[name="theme-color"]').content =
      styles.getPropertyValue(home || root.hasAttribute("data-account") ? "--paper" : "--bg").trim();
  }
  syncTheme();
  theme.onclick = () => {
    const current = root.dataset[preference] || root.dataset.theme;
    root.dataset[preference] = current === "light" ? "dark" : "light";
    syncTheme();
    try { localStorage.setItem("verba_folio_cover_theme", root.dataset[preference]); } catch {}
  };
  if (!home) {
    new MutationObserver(syncTheme).observe(root, { attributeFilter: ["data-theme", "data-account"] });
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
  if (VerbaInstallers.isIOS) {
    const note = document.querySelector(".folio-platform");
    note.hidden = false;
    note.textContent = "APK 仅适用于安卓。iPhone 和 iPad 可直接进入网页版学习。";
  }
  VerbaInstallers.bind(document);
  VerbaExperience.bindUpdates();
})();
