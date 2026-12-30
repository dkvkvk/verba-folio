// Never send study credentials to GitHub. Resolve versioned files only on download intent.
(() => {
  "use strict";
  const repo = "dkvkvk/verba-folio";
  const releases = "https://github.com/" + repo + "/releases";
  const knownVersion = "5.0.2"; // Last published pair if GitHub rate-limits anonymous requests.
  const ios = /iPhone|iPod|iPad/i.test(navigator.userAgent)
    || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const phone = matchMedia("(max-width: 640px)");
  const mobile = () => ios || navigator.userAgentData?.mobile || /Android|Mobile/i.test(navigator.userAgent)
    || (phone.matches && (screen.width <= 640 || matchMedia("(pointer: coarse)").matches));
  const filename = (v, android) => android ? "VerbaFolio-" + v + "-android-arm64.apk"
    : "CET-Practice-Setup-" + v + "-win-x64.exe";
  const url = (v, android) => releases + "/download/v" + v + "/" + filename(v, android);
  let latest, checkedAt = 0, pending;

  function platform(link) {
    return link.dataset.installer === "other" ? !mobile() : mobile();
  }
  function render(link) {
    const android = platform(link);
    link.querySelector("span").textContent = android ? "下载安卓版" : "下载 Windows 版";
    link.title = android ? "Android · ARM64 · APK" : "Windows · x64 · EXE";
    link.href = latest ? latest[android] || releases + "/latest" : url(knownVersion, android);
  }
  const refresh = () => document.querySelectorAll("[data-installer]").forEach(render);

  async function lookup() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    try {
      const res = await fetch("https://api.github.com/repos/" + repo + "/releases/latest", {
        signal: controller.signal, credentials: "omit", referrerPolicy: "no-referrer", cache: "no-cache",
      });
      if (!res.ok) return null;
      const data = await res.json();
      const version = /^v(\d+\.\d+\.\d+)$/.exec(data.tag_name)?.[1];
      if (!version || data.draft || data.prerelease || !Array.isArray(data.assets)) return {};
      const pair = {};
      for (const android of [true, false]) {
        const asset = data.assets.find(file => file.name === filename(version, android)
          && file.state === "uploaded" && file.browser_download_url === url(version, android));
        if (asset) pair[android] = asset.browser_download_url;
      }
      return pair;
    } catch { return null; }
    finally { clearTimeout(timer); }
  }

  function resolve() {
    if (latest && Date.now() - checkedAt < 300000) return Promise.resolve(latest);
    if (!pending) pending = lookup().then(result => {
      if (result) { latest = result; checkedAt = Date.now(); refresh(); }
      return result;
    }).finally(() => { pending = null; });
    return pending;
  }

  function status(link, message) {
    const container = link.closest("dialog") || document.body;
    let node = container.querySelector(".installer-status");
    if (!node) {
      node = document.createElement("div");
      node.className = "installer-status";
      node.setAttribute("role", "status");
      container.append(node);
    }
    node.textContent = message;
    clearTimeout(node.dismiss);
    node.hidden = !message;
    node.dismiss = setTimeout(() => { node.hidden = true; }, 4200);
  }

  async function download(event) {
    const link = event.currentTarget;
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (link.hasAttribute("aria-busy")) return;
    if (!navigator.onLine) return status(link, "安装包需要联网下载，请连接网络后重试。");
    const android = platform(link);
    link.setAttribute("aria-busy", "true");
    const timer = setTimeout(() => status(link, "正在获取最新安装包…"), 350);
    const result = await resolve();
    clearTimeout(timer);
    link.removeAttribute("aria-busy");
    if (!link.isConnected) return;
    if (!navigator.onLine) return status(link, "网络已断开，请联网后重新下载。");
    if (result && !result[android]) return status(link, "最新版暂未提供对应安装包，请稍后重试。");
    const file = result?.[android] || latest?.[android] || url(knownVersion, android);
    status(link, result ? "" : "版本查询暂不可用，下载已确认的 " + file.split("/").at(-2) + " 版。");
    // A native navigation follows GitHub's signed redirect without buffering the EXE in memory.
    const a = document.createElement("a");
    a.rel = "noreferrer";
    a.href = file;
    a.click();
  }

  function bind(scope) {
    for (const link of scope.querySelectorAll("[data-installer]")) {
      render(link);
      link.onclick = download;
      link.onpointerenter = link.onfocus = () => { if (navigator.onLine) resolve(); };
    }
  }
  phone.addEventListener("change", refresh);
  window.VerbaInstallers = { bind, isIOS: ios };
})();
