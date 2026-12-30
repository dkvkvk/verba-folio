// Never send study credentials to GitHub. Resolve versioned files only on download intent.
(() => {
  "use strict";
  const repo = "dkvkvk/verba-folio";
  const releases = "https://github.com/" + repo + "/releases";
  const knownVersion = "5.0.2"; // Last published pair if GitHub rate-limits anonymous requests.
  const phone = matchMedia("(max-width: 640px)");

  function detectPlatform() {
    const ua = navigator.userAgent || "";
    const uad = navigator.userAgentData?.platform || "";
    const plat = navigator.platform || "";
    if (/iPhone|iPod|iPad/i.test(ua) || (plat === "MacIntel" && navigator.maxTouchPoints > 1)) return "ios";
    if (/Android/i.test(ua)) return "android";
    if (navigator.userAgentData?.mobile || /Mobile/i.test(ua)
      || (phone.matches && (screen.width <= 640 || matchMedia("(pointer: coarse)").matches))) return "android";
    if (/Windows/i.test(ua)) return "windows";
    if (/Macintosh|Mac OS X/i.test(ua)) return "macos";
    if (/Linux|X11|CrOS/i.test(ua)) return "linux";
    if (/Win/i.test(uad || plat)) return "windows";
    if (/macOS|Mac/i.test(uad || plat)) return "macos";
    if (/Linux|CrOS/i.test(uad || plat)) return "linux";
    return "windows";
  }

  const filename = (v, android) => android ? "VerbaFolio-" + v + "-android-arm64.apk"
    : "CET-Practice-Setup-" + v + "-win-x64.exe";
  const url = (v, android) => releases + "/download/v" + v + "/" + filename(v, android);
  let latest, checkedAt = 0, pending;

  function platformHint(plat = detectPlatform()) {
    if (plat === "ios") return "iPhone 与 iPad 请直接使用网页版学习，通过 Safari「添加到主屏幕」即可离线全屏使用。";
    if (plat === "macos") return "macOS 可直接使用网页版离线学习，或通过浏览器安装为桌面应用；原生安装包目前提供 Windows 与安卓版。";
    if (plat === "linux") return "Linux 可直接使用网页版离线学习，或通过浏览器安装为桌面应用；原生安装包目前提供 Windows 与安卓版。";
    return "";
  }

  function linkTarget(link) {
    const plat = detectPlatform();
    const other = link.dataset.installer === "other";
    if (plat === "windows") return other ? { kind: "apk" } : { kind: "exe" };
    if (plat === "android") return other ? { kind: "exe" } : { kind: "apk" };
    if (plat === "ios") return other ? { kind: "releases" } : { kind: "guide", plat: "ios" };
    return other ? { kind: "releases" } : { kind: "guide", plat };
  }

  function render(link) {
    const target = linkTarget(link);
    const label = link.querySelector("span") || link;
    if (target.kind === "exe") {
      label.textContent = "下载 Windows 版";
      link.title = "Windows · x64 · EXE";
      link.href = latest ? latest[false] || releases + "/latest" : url(knownVersion, false);
      link.removeAttribute("data-guide-platform");
    } else if (target.kind === "apk") {
      label.textContent = "下载安卓版";
      link.title = "Android · ARM64 · APK";
      link.href = latest ? latest[true] || releases + "/latest" : url(knownVersion, true);
      link.removeAttribute("data-guide-platform");
    } else if (target.kind === "guide") {
      label.textContent = target.plat === "ios" ? "添加到主屏幕" : "网页应用与安装包";
      link.title = target.plat === "ios" ? "查看 iPhone / iPad 添加到主屏幕指引" : "查看当前平台使用方式与其他安装包";
      link.href = releases + "/latest";
      link.dataset.guidePlatform = target.plat;
    } else {
      label.textContent = "其他平台安装包";
      link.title = "查看 GitHub 最新正式版安装包（Windows / Android）";
      link.href = releases + "/latest";
      link.removeAttribute("data-guide-platform");
    }
  }
  const refresh = () => {
    document.querySelectorAll("[data-installer]").forEach(render);
    const note = document.querySelector(".folio-platform");
    if (note) {
      const hint = platformHint();
      note.textContent = hint;
      note.hidden = !hint;
    }
  };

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

  function openPlatformGuide(plat, trigger) {
    if (document.querySelector("dialog[open]")) return;
    const dialog = document.createElement("dialog");
    dialog.className = "quick-dialog platform-guide-dialog";
    const isIOS = plat === "ios";
    const name = isIOS ? "iPhone / iPad" : plat === "macos" ? "macOS" : "Linux";
    dialog.setAttribute("aria-labelledby", "platform-guide-title");
    dialog.innerHTML = isIOS ? `
      <div class="row space-between">
        <h2 class="card-title" id="platform-guide-title">添加到主屏幕</h2>
        <form method="dialog"><button class="btn-quiet" type="submit">关闭</button></form>
      </div>
      <p class="muted">iPhone 和 iPad 无需下载 APK，直接用网页版即可离线练习真题、背单词与云同步。</p>
      <ol class="platform-guide-steps">
        <li>使用 <strong>Safari</strong> 打开本站（red2blue.xyz）。</li>
        <li>轻点底部或顶部的<strong>分享</strong>图标（方框带向上箭头）。</li>
        <li>在菜单中选择<strong>「添加到主屏幕」</strong>并确认，即可像 App 一样全屏离线使用。</li>
      </ol>
      <div class="row">
        <a class="btn-primary" href="?page=today">进入网页版学习</a>
        <a class="btn-quiet" href="${releases}/latest" target="_blank" rel="noopener noreferrer">查看其他平台安装包 ↗</a>
      </div>` : `
      <div class="row space-between">
        <h2 class="card-title" id="platform-guide-title">${name} 使用说明</h2>
        <form method="dialog"><button class="btn-quiet" type="submit">关闭</button></form>
      </div>
      <p class="muted">当前桌面客户端仅提供 Windows 安装包（EXE），移动端提供安卓安装包（APK），请勿在 ${name} 上安装 Windows 软件包。</p>
      <ol class="platform-guide-steps">
        <li>推荐直接使用当前<strong>网页版</strong>，支持完整题库离线缓存、背词、写译与加密同步。</li>
        <li>在 Chrome / Edge / Safari 地址栏或菜单中选择<strong>「安装应用 / 添加到程序坞」</strong>，即可独立窗口运行。</li>
      </ol>
      <div class="row">
        <a class="btn-primary" href="?page=today">进入网页版学习</a>
        <a class="btn-secondary" href="${releases}/latest" target="_blank" rel="noopener noreferrer">查看 Windows / 安卓安装包 ↗</a>
      </div>`;
    document.body.append(dialog);
    dialog.addEventListener("close", () => {
      dialog.remove();
      trigger?.focus?.({ preventScroll: true });
    }, { once: true });
    dialog.showModal();
    dialog.querySelector("button, a")?.focus({ preventScroll: true });
  }

  async function download(event) {
    const link = event.currentTarget;
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const target = linkTarget(link);
    if (target.kind === "releases") {
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      return;
    }
    event.preventDefault();
    if (target.kind === "guide") {
      openPlatformGuide(target.plat, link);
      return;
    }
    if (link.hasAttribute("aria-busy")) return;
    if (!navigator.onLine) return status(link, "安装包需要联网下载，请连接网络后重试。");
    const android = target.kind === "apk";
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
      link.onpointerenter = link.onfocus = () => {
        const kind = linkTarget(link).kind;
        if (navigator.onLine && (kind === "exe" || kind === "apk")) resolve();
      };
    }
    refresh();
  }
  phone.addEventListener("change", refresh);
  window.VerbaInstallers = {
    bind,
    detectPlatform,
    platformHint,
    get isIOS() { return detectPlatform() === "ios"; },
  };
})();
