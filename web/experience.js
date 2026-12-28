// Shared dialog focus, reading controls and service worker lifecycle.
(function (root) {
  "use strict";

  const scales = { compact: "紧凑", normal: "标准", large: "舒阔" };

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

  root.VerbaExperience = { readingPicker, openDialog, ask, bindUpdates, bindPrint };
})(window);
