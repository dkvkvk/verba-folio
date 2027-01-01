// Login metadata contains no credentials. The owner hash stays with local records on logout.
(function (root) {
  "use strict";
  const cloud = root.VerbaCloud;
  const labels = { vocabulary: "词卡", compositions: "写译", highlights: "高亮", notes: "笔记",
    videoLinks: "视频", mastery: "掌握状态", examSims: "模考", mistakeTags: "错因", bookmarks: "收藏", attempts: "作答" };

  async function choose(options) {
    if (!options.length) throw Error("这份历史中没有可单独找回的差异记录。");
    const sheet = document.createElement("dialog");
    sheet.className = "quick-dialog vf-history";
    sheet.setAttribute("aria-label", "选择要找回的记录");
    sheet.innerHTML = '<form method="dialog" class="highlight-editor-form"><h2 class="card-title">选择要找回的记录</h2>' +
      '<input class="input-control" type="search" aria-label="筛选记录" placeholder="输入关键词筛选">' +
      '<div class="vf-list"></div><button class="btn-quiet" value="">取消</button></form>';
    const filter = sheet.querySelector("input"), list = sheet.querySelector(".vf-list");
    const rows = options.map(({ field, row }, n) => [n, labels[field] + " · " +
      [row.term, row.meaning, row.paper_key, row.uid || row.key, row.draft || row.text || row.note || row.bvid || row.id,
        row.tags?.join(" ")].filter(Boolean).join(" · ").slice(0, 240)]);
    filter.oninput = () => {
      list.replaceChildren();
      for (const [n, label] of rows) {
        if (!label.toLowerCase().includes(filter.value.trim().toLowerCase())) continue;
        const button = document.createElement("button");
        button.value = String(n);
        button.type = "button";
        button.className = "btn-secondary";
        button.textContent = label;
        button.onclick = () => sheet.close(button.value);
        list.append(button);
        if (list.children.length >= 100) { list.append("输入关键词可缩小范围。"); break; }
      }
    };
    filter.oninput();
    document.body.append(sheet);
    return new Promise(resolve => {
      sheet.onclose = () => { sheet.remove(); resolve(sheet.returnValue ? options[Number(sheet.returnValue)] : null); };
      root.VerbaExperience.openDialog(sheet, "input");
    });
  }

  function create(state, { gate, saveState, mergeSavedProgress, applyAppearance, updateSyncBadge, refreshOverview, canSync }) {
    const c = state.cloud;
    let api, pass = "", automatic = false, timer, retryAt = 0, renderStatus = () => {};
    let status = "", detail = "", synchronizedRevision, autoPending = false, unlocked = false;
    const addressKey = "vf-remembered-service";
    const autoKey = "vf-server-auto";
    const ownerKey = "vf-local-owner";
    let profile = "";
    function otherOwner() {
      const owner = preferred(ownerKey);
      return Boolean(profile && owner && profile !== owner);
    }
    async function profileFor(client) {
      const scope = [client.base, client.account].join("\n");
      const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(scope));
      return Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, "0")).join("");
    }
    async function activate(client, message) {
      const id = await profileFor(client);
      if (api !== client || !checkLogin()) return;
      profile = id;
      unlocked = client.mode === "account";
      automatic = unlocked && !otherOwner() && !c.autoSync && preferred(autoKey) !== "off";
      if (automatic && !preferred(ownerKey)) prefer(ownerKey, profile);
      report(automatic ? "待同步" : "已登录", message);
      schedule(250);
    }
    let restoring = false, rememberLogin = true, resumeTimer, resumeDelay = 2000;
    const channel = typeof root.BroadcastChannel === "function" ? new root.BroadcastChannel("vf-cloud-login") : null;
    channel?.unref?.();
    let binding = "", sessionEpoch = "", clearPanel = () => {}, activeDialog;
    function preferred(key) {
      try { return localStorage.getItem(key) || ""; } catch { return ""; }
    }
    function prefer(key, value) {
      try {
        if (value) localStorage.setItem(key, value); else localStorage.removeItem(key);
        return true;
      } catch { return false; }
    }
    function service(raw) {
      // Support the original origin-only preference. The marker also distinguishes
      // two logins on the same server, without storing account or device identifiers.
      try { return JSON.parse(raw)?.origin || ""; } catch { return raw; }
    }
    function markerId(raw) {
      try { return JSON.parse(raw)?.change || raw; } catch { return raw; }
    }
    async function dialog(show) {
      if (document.querySelector("dialog[open]")) return null;
      const answer = show();
      const opened = activeDialog = document.querySelector("dialog[open]");
      try { return await answer; }
      finally { if (activeDialog === opened) activeDialog = null; }
    }
    const ask = options => dialog(() => root.VerbaExperience.ask(options));
    const report = (text, reason = "") => {
      status = text; detail = reason;
      renderStatus();
      updateSyncBadge();
    };
    const currentStatus = () => !api?.account ? "" : !navigator.onLine ? "离线，已存本机" :
      status === "需要处理" ? status : !unlocked ? "已登录" :
        !automatic ? "已暂停同步" : synchronizedRevision !== c.revision ? "待同步" : status;
    const canRun = () => !document.hidden && !document.querySelector("dialog[open], #cloud-preview:not([hidden])") &&
      !(document.activeElement?.matches("textarea, input:not([type=checkbox]), [contenteditable=true]") &&
        document.activeElement.getClientRects().length) && canSync();
    const read = () => {
      mergeSavedProgress(undefined, true);
      return root.VerbaSync.buildPayload(state.snapshot, state.webRecords);
    };
    function schedule(wait = 1000) {
      clearTimeout(timer);
      if (!api?.account || !automatic || !unlocked || c.autoSync || document.hidden || !navigator.onLine) return;
      if (gate.busy) autoPending = true;
      timer = setTimeout(() => {
        if (!automatic || !api || c.autoSync || !navigator.onLine || document.hidden) return;
        if (otherOwner()) { stopAuto(); return; }
        if (gate.busy || !canRun()) { schedule(2000); return; }
        run(true);
      }, Math.max(wait, retryAt - Date.now()));
    }
    function stopAuto() {
      automatic = false;
      clearTimeout(timer);
      autoPending = false;
      renderStatus();
    }
    function disconnect() {
      const old = api;
      api = null; pass = ""; profile = ""; unlocked = false; binding = ""; sessionEpoch = ""; synchronizedRevision = undefined; retryAt = 0;
      stopAuto();
      activeDialog?.close();
      clearPanel();
      return old;
    }
    function accountRevoked(active, error) {
      if (!error.revoked || !active || api !== active || !checkLogin()) return false;
      disconnect().close();
      publishLogin(null);
      report("", "此设备的登录已失效，本机学习记录已保留。请重新登录。");
      return true;
    }
    function dropOtherTab(changed, remembered = Boolean(service(preferred(addressKey)))) {
      const hint = changed ? (remembered ? "另一标签页已更换登录，请刷新页面。" : "另一标签页已更换登录，本机学习记录已保留。") :
        "另一标签页已退出，本机学习记录已保留。";
      if (!api) {
        if (changed && remembered && !document.querySelector('[data-login]:not([hidden])')) {
          resume();
          return true;
        }
        if (!status && detail.startsWith("另一标签页已更换登录")) report("", hint);
        return false;
      }
      disconnect().close();
      report("", hint);
      return false;
    }
    function checkLogin() {
      const saved = preferred(addressKey);
      if (!api) {
        if (saved && service(saved) && !document.querySelector('[data-login]:not([hidden])')) resume();
        return true;
      }
      if (saved === binding) return true;
      return dropOtherTab(Boolean(saved), Boolean(service(saved)));
    }
    function publishLogin(origin) {
      prefer("vf-account-confirmed", ""); // retire pre-auto per-session consent
      sessionEpoch = origin === null ? "" : crypto.randomUUID();
      const marker = origin === null ? "" : JSON.stringify(origin ? { origin, change: sessionEpoch } : { change: sessionEpoch });
      const stored = prefer(addressKey, marker);
      if (origin !== null) binding = stored ? marker : preferred(addressKey);
      channel?.postMessage({
        epoch: sessionEpoch,
        changed: origin !== null,
        remembered: Boolean(origin),
        username: origin ? (api?.username || "") : "",
      });
      return stored;
    }
    if (channel) channel.onmessage = ({ data }) => {
      if (data?.epoch !== sessionEpoch) dropOtherTab(Boolean(data?.changed), Boolean(data?.remembered));
    };
    root.addEventListener("storage", event => {
      if (event.key === addressKey || event.key === null) checkLogin();
      if (event.key === ownerKey && otherOwner() || event.key === autoKey && event.newValue === "off") stopAuto();
      if (event.key === autoKey && event.newValue === "on" && unlocked && !otherOwner() && !c.autoSync) {
        automatic = true;
        schedule();
        renderStatus();
      }
    });
    function wake() { if (checkLogin()) schedule(300); }
    root.addEventListener("pageshow", wake);
    root.addEventListener("focus", wake);
    function commit(result) {
      const previous = [state.snapshot, state.webRecords];
      [state.snapshot, state.webRecords] = [result.snapshot, result.web_records];
      try { saveState(); }
      catch (error) {
        [state.snapshot, state.webRecords] = previous;
        throw error;
      }
      applyAppearance();
      refreshOverview(state);
    }
    async function run(auto, version, entered = pass, repeat = "") {
      if (!checkLogin() || !api?.account || (auto && !automatic)) return;
      if (!navigator.onLine) { report("离线，已存本机"); return; }
      if (!gate.begin()) { if (auto) schedule(); return; }
      const active = api;
      const current = () => api === active && checkLogin() && !!active.account && (!auto || (automatic && !c.autoSync && !otherOwner()));
      try {
        autoPending = false;
        if (!auto || synchronizedRevision !== c.revision) report("待同步", "正在核对档案…");
        const managed = active.mode === "account";
        if (managed) {
          entered = await active.accountSecret();
          if (!current()) return;
          repeat = entered;
        }
        saveState();
        const io = {
          read, current, commit, choose: options => dialog(() => choose(options)), ready: canRun,
          backup: text => root.VerbaStudyTools.download(text,
            (managed ? "verba-before-account-" : "verba-before-restore-") + Date.now() + ".encrypted.json", "application/json"),
          confirm: async (s, result, remote, retries) => {
            if (!version && active.mode && !otherOwner()) return true;
            const currentLocal = read();
            const list = Object.entries(labels).flatMap(([field, title]) => {
              const count = doc => {
                const rows = field === "vocabulary" ? doc?.snapshot.vocabulary : Object.values(doc?.web_records?.[field] || {});
                return rows?.filter(row => !row.deleted).length || 0;
              };
              const counts = [currentLocal, remote, result].map(count);
              return counts.some(Boolean) ? [[title, counts.join(" → ")]] : [];
            });
            return ask({
              title: version ? "历史恢复预览" : "Verba 云同步预览",
              message: (retries ? "档案已变化，已重新计算。" : "") +
                (version ? "先下载本机加密备份，再恢复所选记录。" + (managed ? "请使用此账号导入这份备份。" : "") :
                  "请确认本机记录属于" + (active.username ? "「" + active.username + "」" : "此账号") + "。" +
                  (managed ? "档案由服务器管理密钥，登录后即可同步。" : "")),
              details: [...(list.length ? [["记录概览", "本机 → 云端 → 合并后"], ...list] : []),
                ["本机变化", "新增 " + s.added + " · 更新 " + s.updated + " · 移除 " + s.deleted],
                ...(s.remoteDeleted ? [["云端移除", s.remoteDeleted + " 条"]] : []),
                ...(s.conflicts ? [["同一条内容不同", s.conflicts + " 条"]] : [])],
              confirmLabel: version ? "备份并恢复" : "确认合并",
            });
          },
        };
        const execute = () => cloud.synchronize(active, entered, io, { automatic: auto, version, repeat });
        const outcome = navigator.locks ? await navigator.locks.request("vf-cloud:" + active.account, execute) : await execute();
        if (!current()) return;
        if (!outcome) { report(currentStatus(), "已取消，未提交预览。"); return; }
        if (auto && !canRun()) { autoPending = true; report("待同步", "编辑完成后将继续自动同步。"); return; }
        if (profile && preferred(ownerKey) !== profile) prefer(ownerKey, profile);
        retryAt = 0;
        if (!unlocked) automatic = !c.autoSync && preferred(autoKey) !== "off";
        unlocked = true;
        if (!managed) pass = entered;
        const oldTime = c.lastSyncAt;
        const revision = c.revision;
        c.lastSyncAt = Math.floor(Date.now() / 1000);
        try { saveState(); } catch (error) { c.lastSyncAt = oldTime; throw error; }
        refreshOverview(state);
        if (outcome.clean && c.revision === revision) {
          synchronizedRevision = revision;
          autoPending = false;
          report("已同步", outcome.sent ? "已保存新的加密版本。" : "云端内容一致，无需重复上传。");
        } else { autoPending = true; report("待同步"); }
      } catch (error) {
        if (!current() || accountRevoked(active, error)) return;
        if (error.code === "editing" || error.code === 0 || error.code >= 500 || error.code === 412 || error.code === 429) {
          retryAt = Date.now() + Math.max(10, error.retry || 0) * 1000;
          autoPending = true;
          report("待同步", error.message);
        } else {
          if (error.code === 401) stopAuto();
          report("需要处理", error.name === "QuotaExceededError" ? "本机存储已满，请导出备份并腾出空间。" : error.message);
        }
      } finally {
        gate.finish();
        renderStatus();
        // The next head check picks up remote-only edits without another click.
        schedule(autoPending ? 1000 : 60000);
      }
    }

    async function remember(client, tempStored) {
      if (api !== client || !checkLogin()) return "";
      if (!rememberLogin || cloud.temporaryLogin(root.location, client.base)) {
        return tempStored ? "本次临时登录。" : "未能清除原登录偏好，请检查浏览器存储。";
      }
      try {
        await client.remember();
        if (api !== client || !checkLogin()) return "";
        if (publishLogin(new URL(client.base).origin)) return "已保持登录。";
      } catch { /* Sign-in succeeded. Keep the current access token until it expires. */ }
      if (api === client && checkLogin()) publishLogin("");
      return "浏览器未能保持登录，关闭后请重新登录。";
    }
    async function resume() {
      clearTimeout(resumeTimer);
      const saved = preferred(addressKey), address = service(saved);
      if (!address || restoring || api || !navigator.onLine) return;
      restoring = true;
      renderStatus();
      try {
        const client = cloud.connect(address);
        await client.remember();
        if (api || preferred(addressKey) !== saved) { client.close(); return; }
        binding = saved;
        sessionEpoch = markerId(saved);
        api = client;
        resumeDelay = 2000;
        await activate(client, "登录已恢复。");
      } catch (error) {
        if (api || preferred(addressKey) !== saved) return;
        if (error.code === 401) publishLogin(null);
        else if (navigator.onLine && (error.code === 0 || error.code >= 500 || error.code === 429)) {
          // The online event may have fired while the interrupted fetch was still pending.
          resumeTimer = setTimeout(resume, Math.max(resumeDelay, (error.retry || 0) * 1000));
          resumeDelay = Math.min(60000, resumeDelay * 2);
        }
        report("", error.code === 401 ? "登录已过期，请重新登录。" : "暂时无法恢复登录，本机可继续学习。");
      } finally {
        restoring = false;
        renderStatus();
      }
    }
    root.addEventListener("offline", () => renderStatus());
    root.addEventListener("online", () => { renderStatus(); resume(); wake(); });
    queueMicrotask(resume);
    function mount(panel, heading, standalone = false) {
      panel.innerHTML = (standalone ? "" : "<summary>Verba 账号</summary>") +
        '<form data-login method="post" novalidate>' +
        '<p class="muted" data-hint hidden></p>' +
        '<div class="form-grid"><label for="vf-user">用户名</label>' +
        '<input id="vf-user" class="input-control" autocapitalize="none" spellcheck="false" maxlength="32" enterkeyhint="next">' +
        '<label for="vf-password">登录密码</label><input id="vf-password" class="input-control" type="password">' +
        '<label for="vf-again">确认登录密码</label><input id="vf-again" class="input-control" type="password" autocomplete="new-password">' +
        '<label for="vf-code">邀请码</label><input id="vf-code" class="input-control" type="password" autocomplete="off">' +
        '<label for="vf-email" hidden>邮箱</label><input id="vf-email" hidden class="input-control" type="email" autocomplete="email" maxlength="254">' +
        '<label for="vf-pin" id="vf-pin-label" hidden>邮箱验证码</label><div class="vf-email-row" role="group" aria-labelledby="vf-pin-label" hidden>' +
        '<input id="vf-pin" class="input-control" inputmode="numeric" placeholder="6 位数字" autocomplete="one-time-code" maxlength="6" aria-describedby="vf-sent">' +
        '<button id="vf-send" class="btn-secondary" type="button">获取验证码</button></div>' +
        '<p id="vf-sent" role="status" class="muted" hidden></p></div>' +
        '<label class="cloud-auto-sync" data-remember><input id="vf-remember" type="checkbox" checked> 保持登录（公用设备请取消）</label>' +
        '<p data-temporary class="muted" hidden>备用站仅本次登录。需要保持登录时请使用 <a href="https://red2blue.xyz/" target="_blank" rel="noopener noreferrer">正式站</a>。两站的本机记录独立保存。</p>' +
        '<button type="submit" id="vf-join" class="btn-primary">登录</button>' +
        '<div id="vf-mode"><button type="button" class="btn-quiet" data-mode="login">返回登录</button>' +
        '<button type="button" class="btn-quiet" data-mode="register">注册</button>' +
        '<button type="button" class="btn-quiet" data-mode="reset">忘记密码</button></div></form>' +
        '<div class="vf-identity"><strong data-device hidden></strong><p class="muted" id="vf-detail" role="status"></p></div>' +
        '<div data-connected hidden>' +
        '<form data-sync method="post" novalidate><div class="form-grid" data-secrets hidden>' +
        '<label for="vf-secret">原同步口令</label>' +
        '<input id="vf-secret" class="input-control" type="password" autocomplete="off" placeholder="输入以前设置的同步口令">' +
        '<label for="vf-repeat">再次输入口令</label><input id="vf-repeat" class="input-control" type="password" autocomplete="new-password"></div>' +
        '<div class="row"><button type="submit" id="vf-sync" class="btn-primary" hidden>解锁</button>' +
        '<button type="button" id="vf-leave" class="btn-quiet">退出登录</button></div></form>' +
        '<details data-options><summary>同步与账号设置</summary>' +
        '<label class="cloud-auto-sync"><input id="vf-auto" type="checkbox"> 自动同步</label>' +
        '<div class="row"><button id="vf-history" class="btn-secondary">历史版本</button>' +
        '<button id="vf-devices" class="btn-secondary">登录设备</button>' +
        '<button id="vf-delete" class="btn-quiet">删除账号</button></div>' +
        '<div class="vf-list" data-list></div>' +
        '<form data-delete hidden method="post"><p>将永久删除此账号、云端学习档案和历史版本，所有设备将退出。本机学习记录会保留。</p>' +
        '<label for="vf-current">当前登录密码</label><input id="vf-current" class="input-control" type="password" autocomplete="current-password" required>' +
        '<div class="row"><button id="vf-cancel" type="button" class="btn-secondary">取消</button>' +
        '<button type="submit" class="btn-secondary">确认删除账号</button></div></form></details></div>';
      const get = selector => panel.querySelector(selector);
      if (standalone) {
        const prompt = document.createElement("span");
        prompt.textContent = "还没有账号？";
        prompt.setAttribute("aria-hidden", "true");
        get('[data-mode="register"]').prepend(prompt);
      }
      const masks = [];
      for (const input of panel.querySelectorAll('input[type="password"]')) {
        const wrap = document.createElement("div"), toggle = document.createElement("button");
        wrap.className = "vf-password-field";
        toggle.type = "button";
        toggle.className = "btn-quiet";
        toggle.setAttribute("aria-controls", input.id);
        input.spellcheck = false;
        input.autocapitalize = "none";
        input.setAttribute("autocorrect", "off");
        input.before(wrap);
        wrap.append(input, toggle);
        function reveal(show) {
          input.type = show ? "text" : "password";
          toggle.textContent = show ? "隐藏" : "显示";
          toggle.setAttribute("aria-label", toggle.textContent + get('label[for="' + input.id + '"]').textContent);
        }
        toggle.onclick = () => reveal(input.type === "password");
        masks.push(() => reveal(false));
      }
      const maskFields = () => masks.forEach(mask => mask());
      const list = get("[data-list]");
      const addButton = (title, task) => {
        const button = document.createElement("button");
        button.className = "btn-secondary";
        button.textContent = title;
        button.onclick = handle(task);
        list.append(button);
      };
      let busy = false, mode = "login";
      let emailRequired, mailTimer, resendAfter = 0;
      const address = cloud.defaultService(root.location) || root.location.origin;
      function mailFields() {
        const show = mode === "register" && emailRequired === true;
        for (const node of panel.querySelectorAll('[for="vf-email"], #vf-email, [for="vf-pin"], .vf-email-row, #vf-sent')) {
          node.hidden = !show;
        }
        clearTimeout(mailTimer);
        if (!show || !panel.isConnected) return;
        const left = Math.ceil((resendAfter - Date.now()) / 1000);
        get("#vf-send").disabled = busy || gate.busy || restoring || left > 0;
        get("#vf-send").textContent = left > 0 ? left + " 秒后重发" : "获取验证码";
        if (left > 0) mailTimer = setTimeout(mailFields, 1000);
      }
      async function policy() {
        if (emailRequired !== undefined) return;
        const client = cloud.connect(address);
        try { emailRequired = await client.emailRequired(); }
        finally { client.close(); mailFields(); }
      }
      function emailInput() {
        const email = get("#vf-email");
        if (!email.value.trim() || !email.validity.valid) throw Error("请填写有效的邮箱地址。");
        return email.value.trim();
      }
      function loginPreference() {
        const temporary = cloud.temporaryLogin(root.location, address);
        get("[data-remember]").hidden = temporary;
        get("#vf-remember").disabled = temporary;
        get("#vf-remember").checked = rememberLogin && !temporary;
        get("[data-temporary]").hidden = !temporary || !!api?.account;
        get("#vf-user").autocomplete = "username";
        get("#vf-password").autocomplete = mode === "login" ? "current-password" : "new-password";
      }
      function clearCredentials() {
        get("#vf-password").value = get("#vf-again").value = get("#vf-code").value = "";
        get("#vf-email").value = get("#vf-pin").value = get("#vf-sent").textContent = "";
      }
      get("#vf-remember").onchange = e => { rememberLogin = e.target.checked; };
      function selectMode(value) {
        mode = value;
        const login = mode === "login", reset = mode === "reset";
        for (const b of panel.querySelectorAll("[data-mode]")) b.hidden = b.dataset.mode === mode;
        get("[data-hint]").hidden = login;
        get("[data-hint]").textContent = reset ? "请输入原用户名和上次保存的恢复码。重置后其他设备需重新登录。" :
          "用户名 3–32 个字，支持中文。注册后请保存恢复码，忘记密码时需要用到。";
        get('[for="vf-user"]').textContent = login ? "用户名或邮箱" : "用户名";
        get("#vf-user").maxLength = login ? 254 : 32;
        get("#vf-user").placeholder = login ? "输入用户名或邮箱" : "输入用户名";
        mailFields();
        if (mode === "register") policy().catch(() => {
          if (mode === "register" && panel.isConnected) report("需要处理", "暂时无法读取注册要求，提交时会重试。");
        });
        get('[for="vf-password"]').textContent = reset ? "新密码" : "登录密码";
        get("#vf-password").placeholder = login ? "输入登录密码" : "6–128 个字符";
        get("#vf-password").enterKeyHint = login ? "go" : "next";
        for (const id of ["again", "code"]) {
          get("#vf-" + id).parentElement.hidden = get('[for="vf-' + id + '"]').hidden = login;
        }
        get('[for="vf-again"]').textContent = reset ? "确认新密码" : "确认登录密码";
        get('[for="vf-code"]').textContent = reset ? "恢复码" : "邀请码";
        maskFields();
        clearCredentials();
        get("#vf-join").textContent = login ? "登录" : reset ? "重置密码" : "创建账号";
        loginPreference();
      }
      for (const b of panel.querySelectorAll("[data-mode]")) {
        b.onclick = () => {
          if (mode === b.dataset.mode) return;
          selectMode(b.dataset.mode);
          report("", "");
          if (standalone) heading.scrollIntoView({ block: "nearest" });
          get("#vf-user").focus({ preventScroll: true });
        };
      }
      selectMode("login");
      clearPanel = () => {
        selectMode("login");
        get("#vf-current").value = "";
        get("[data-delete]").hidden = true;
        get("[data-options]").open = false;
        get("#vf-secret").value = get("#vf-repeat").value = get("#vf-user").value = "";
        list.replaceChildren();
      };
      renderStatus = () => {
        if (!panel.isConnected) return;
        const linked = !!api?.account;
        heading.querySelector("h1").textContent = linked ? (standalone ? "我的账号" : "云端互通") :
          mode === "login" ? "登录" : mode === "reset" ? "忘记密码" : "注册";
        const subtitle = heading.querySelector(".page-sub");
        subtitle.hidden = standalone && (linked || mode !== "login");
        subtitle.textContent = linked ? "离线时先保存到本机，联网后可继续同步。" :
          standalone ? "在手机和电脑间同步学习进度。" : "素笺研习 · Verba Folio";
        if (!standalone && linked) panel.open = true;
        get("[data-connected]").hidden = !linked;
        loginPreference();
        get("[data-login]").hidden = linked;
        get("#vf-auto").checked = automatic;
        get("#vf-auto").disabled = !unlocked || busy || gate.busy;
        const managed = api?.mode === "account", legacy = api?.mode === "passphrase";
        const unlock = linked && !managed && !unlocked;
        get("[data-secrets]").hidden = !unlock;
        get("#vf-repeat").parentElement.hidden = get('[for="vf-repeat"]').hidden = legacy || managed;
        get('[for="vf-secret"]').textContent = legacy ? "原同步口令" : "同步口令";
        get("#vf-secret").placeholder = legacy ? "输入以前设置的同步口令" : "仅用于本机加解密";
        get('[aria-controls="vf-secret"]').setAttribute("aria-label", get('[aria-controls="vf-secret"]').textContent + get('[for="vf-secret"]').textContent);
        get("#vf-sync").hidden = !unlock;
        const origin = linked ? new URL(api.base).origin : "";
        get("[data-device]").hidden = !linked;
        get("[data-device]").textContent = linked ? [api.username, origin !== address ? origin : ""].filter(Boolean).join(" · ") || "我的账号" : "";
        const hint = unlock && legacy ? "旧档案需要输入原同步口令。" :
          unlock ? "首次创建请重复输入口令，已有档案只填第一栏。" :
          c.autoSync ? "当前使用其他自动同步通道。" : "";
        const live = currentStatus();
        const note = otherOwner() && unlocked ? "本机记录属于另一账号。开启自动同步会将记录合并到当前账号。" :
          managed && live === "已同步" && c.lastSyncAt ?
          new Date(c.lastSyncAt * 1000).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }) :
          detail === "已保持登录。" || detail === "登录已恢复。" ? hint : detail;
        get("#vf-detail").textContent = linked ? [live, navigator.onLine ? note : ""].filter(Boolean).join(" · ") : detail;
        panel.querySelectorAll("button, [data-login] input:not(#vf-remember)").forEach(b => { b.disabled = busy || gate.busy || restoring; });
        mailFields();
      };
      function handle(fn) {
        return async () => {
          if (busy || gate.busy || restoring || !checkLogin()) return;
          const active = api;
          busy = true;
          renderStatus();
          try { await fn(); }
          catch (error) {
            if (!accountRevoked(active, error) && (!active || api === active)) report("需要处理", error.message);
          }
          finally { busy = false; renderStatus(); }
        };
      }
      get("#vf-code").oninput = get("#vf-email").oninput = () => {
        get("#vf-pin").value = get("#vf-sent").textContent = "";
      };
      get("#vf-send").onclick = handle(async () => {
        const code = get("#vf-code").value.trim();
        if (mode !== "register" || !emailRequired || resendAfter > Date.now()) return;
        if (!code.startsWith("invite-")) throw Error("请先填写邀请码。");
        const client = cloud.connect(address);
        try { await client.emailCode(code, emailInput()); }
        finally { client.close(); }
        resendAfter = Date.now() + 60000;
        get("#vf-pin").value = "";
        get("#vf-sent").textContent = "验证码已发送，5 分钟内有效。请留意垃圾邮件。";
        report("", "");
      });
      const join = handle(async () => {
        if (api) return;
        const method = mode, code = method === "login" ? undefined : get("#vf-code").value.trim();
        const username = get("#vf-user").value.trim(), password = get("#vf-password").value;
        if (!username || !password) throw Error("请填写用户名和登录密码。");
        const length = Array.from(password).length;
        if (method !== "login" && (!password.trim() || length < 6 || length > 128)) {
          throw Error("登录密码需要 6–128 个字符。");
        }
        if (method !== "login" && password !== get("#vf-again").value) throw Error("两次密码不一致。");
        if (method === "register" && !code.startsWith("invite-")) throw Error("请填写有效的邀请码。");
        if (method === "register") await policy();
        const email = method === "register" && emailRequired ? emailInput() : undefined;
        const pin = get("#vf-pin").value.trim();
        if (email && !/^\d{6}$/.test(pin)) throw Error("请填写 6 位邮箱验证码。");
        if (method === "reset" && !code.startsWith("recover-")) throw Error("请填写注册或上次重置时保存的恢复码。");
        const client = cloud.connect(address);
        get("#vf-password").value = get("#vf-again").value = "";
        const recovery = await client.signIn(username, password, "网页浏览器", code, email, pin);
        clearCredentials();
        api = client;
        const tempStored = publishLogin("");
        get("#vf-code").value = get("#vf-user").value = "";
        if (recovery) await ask({ title: "请单独保存恢复码",
          message: "仅显示一次。忘记密码时请使用此恢复码，旧恢复码失效。", details: [["恢复码", recovery]], confirmLabel: "已妥善保存" });
        if (api !== client || !checkLogin()) return;
        const message = await remember(client, tempStored);
        if (api === client) await activate(client, message);
      });
      get("[data-login]").onsubmit = async event => {
        event.preventDefault();
        maskFields();
        await join();
        if (!api && detail) get("#vf-detail").scrollIntoView({ block: "nearest" });
      };
      get("#vf-delete").onclick = () => {
        get("[data-delete]").hidden = false;
        get("#vf-current").focus();
      };
      get("#vf-cancel").onclick = () => {
        maskFields();
        get("#vf-current").value = "";
        get("[data-delete]").hidden = true;
        get("#vf-delete").focus();
      };
      const removeAccount = handle(async () => {
        const client = api, password = get("#vf-current").value;
        maskFields();
        get("#vf-current").value = "";
        if (!client?.account || !password) return;
        await client.deleteAccount(password);
        if (client !== api || !checkLogin()) return;
        disconnect();
        publishLogin(null);
        report("", "账号已删除，本机学习记录已保留。");
      });
      get("[data-delete]").onsubmit = event => { event.preventDefault(); return removeAccount(); };
      get("#vf-leave").onclick = handle(async () => {
        const old = disconnect();
        publishLogin(null);
        try { await old.logout(); report("", "已退出，本机学习记录已保留。"); }
        catch { report("", "本机已退出。服务未确认撤销，请从另一台设备撤销。"); }
      });
      function manual(version) {
        const entered = get("#vf-secret").value || pass, repeat = get("#vf-repeat").value;
        maskFields();
        get("#vf-secret").value = get("#vf-repeat").value = "";
        return run(false, version, entered, repeat);
      }
      const startSync = handle(() => manual());
      get("[data-sync]").onsubmit = event => { event.preventDefault(); if (!get("#vf-sync").hidden) return startSync(); };
      get("[data-options]").ontoggle = event => {
        if (!event.target.open) {
          maskFields();
          get("#vf-current").value = "";
          get("[data-delete]").hidden = true;
          list.replaceChildren();
        }
      };
      get("#vf-auto").onchange = async event => {
        if (!event.target.checked) { prefer(autoKey, "off"); stopAuto(); return; }
        const active = api;
        if (!unlocked || !active?.account || !checkLogin()) { renderStatus(); return; }
        if (c.autoSync) {
          if (!await ask({ title: "切换自动同步通道", message: "将停用原通道的自动同步，保留其档案。",
            confirmLabel: "切换到 Verba" })) { renderStatus(); return; }
          if (api !== active || !checkLogin()) return;
          c.autoSync = false;
          try { saveState(); } catch { c.autoSync = true; renderStatus(); return; }
          const otherChannel = document.getElementById("cloud-auto-sync");
          if (otherChannel) otherChannel.checked = false;
        }
        if (otherOwner() && !prefer(ownerKey, profile)) {
          report("需要处理", "无法保存本机账号设置，请检查浏览器存储。");
          return;
        }
        automatic = true;
        prefer(autoKey, "on");
        renderStatus();
        schedule();
      };
      function showDevices(active, devices, note = "") {
        if (active !== api || !checkLogin() || !get("[data-options]").open) return;
        const hint = document.createElement("p");
        hint.className = "muted";
        hint.role = "status";
        hint.textContent = note || "每次登录单独列出。退出后保留该设备的本机学习记录。";
        list.replaceChildren(hint);
        const ordered = [...devices].sort((a, b) => Number(b.id === active.device) - Number(a.id === active.device) || b.seen - a.seen);
        for (const device of ordered) {
          const row = document.createElement("div"), identity = document.createElement("div");
          const label = document.createElement("strong"), seen = document.createElement("small");
          const current = device.id === active.device;
          const title = device.name + " · " + device.id.slice(-6);
          row.className = "vf-login-device";
          label.textContent = current ? device.name + " · 当前设备" : title;
          seen.textContent = "最近活动 " + new Date(device.seen * 1000).toLocaleString();
          seen.className = "muted";
          identity.append(label, seen);
          row.append(identity);
          if (!current) {
            const revoke = document.createElement("button");
            revoke.className = "btn-secondary";
            revoke.textContent = "退出";
            revoke.setAttribute("aria-label", "退出 " + title);
            revoke.onclick = handle(async () => {
              if (active !== api || !await ask({ title:"让这台设备退出登录？",
                message:title + " 需要重新登录才能继续同步。本机和云端的学习记录都会保留。",
                confirmLabel:"退出该设备" })) return;
              if (api !== active || !checkLogin() || !row.isConnected) return;
              let message = "已退出 " + title + "。";
              try { await active.revoke(device.id); }
              catch (error) {
                if (!error.unknownDevice) throw error;
                message = "该设备已退出。";
              }
              showDevices(active, devices.filter(d => d.id !== device.id), message);
            });
            row.append(revoke);
          }
          list.append(row);
        }
      }
      get("#vf-devices").onclick = handle(async () => {
        const active = api;
        list.textContent = navigator.onLine ? "正在读取登录设备…" : "联网后可查看登录设备。";
        if (!navigator.onLine) return;
        try { showDevices(active, (await active.devices()).devices); }
        catch (error) { if (api === active) list.replaceChildren(); throw error; }
      });
      get("#vf-history").onclick = handle(async () => {
        const history = await api.history();
        list.replaceChildren();
        if (!history.length) list.textContent = "还没有历史版本。";
        for (const row of history) addButton("查看第 " + row.version + " 版 · " + new Date(row.ts * 1000).toLocaleString() +
          " · " + Math.ceil(row.size / 1024) + " KiB", () => manual(row.version));
      });
      renderStatus();
    }
    return { mount, schedule, stopAuto, get status() { return currentStatus(); },
      get accountAction() { return api?.account ? "我的账号" : "登录"; },
      get username() { return api?.username || ""; },
      async readAccountBackup(text) {
        const active = api;
        if (!checkLogin() || active?.mode !== "account") throw Error("请先登录创建这份备份的账号。");
        const backup = await root.VerbaSync.parseBackupAsync(text, await active.accountSecret());
        if (active !== api || !checkLogin()) throw Error("登录账号已变化，请重新选择文件。");
        return backup;
      },
      get automatic() { return automatic; } };
  }
  root.VerbaCloudPanel = { create };
})(window);
