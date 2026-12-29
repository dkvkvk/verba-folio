// Only the origin, a non-secret login change marker and the sync preference are stored.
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
    let status = "", detail = "", synchronizedRevision, autoPending = false;
    const addressKey = "vf-remembered-service";
    const autoKey = "vf-server-auto";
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
      !pass && !gate.busy && status !== "需要处理" ? "已登录，待解锁" :
      status === "需要处理" ? status : synchronizedRevision !== c.revision ? "待同步" : status;
    const canRun = () => !document.hidden && !document.querySelector("dialog[open], #cloud-preview:not([hidden])") &&
      !document.activeElement?.matches("textarea, input:not([type=checkbox]), [contenteditable=true]") && canSync();
    const read = () => {
      mergeSavedProgress(undefined, true);
      return root.VerbaSync.buildPayload(state.snapshot, state.webRecords);
    };
    function schedule() {
      clearTimeout(timer);
      if (!api?.account || !automatic || !pass || c.autoSync || document.hidden || !navigator.onLine) return;
      if (gate.busy) { autoPending = true; return; }
      timer = setTimeout(() => {
        if (!automatic || !api || c.autoSync || !navigator.onLine || document.hidden) return;
        if (!canRun()) { retryAt = Date.now() + 10000; schedule(); return; }
        run(true);
      }, Math.max(1000, retryAt - Date.now()));
    }
    function stopAuto() {
      automatic = false;
      clearTimeout(timer);
      autoPending = false;
      renderStatus();
    }
    function disconnect() {
      const old = api;
      api = null; pass = ""; binding = ""; sessionEpoch = ""; synchronizedRevision = undefined; retryAt = 0;
      stopAuto();
      activeDialog?.close();
      clearPanel();
      return old;
    }
    function dropOtherTab(changed, remembered = Boolean(service(preferred(addressKey)))) {
      const hint = changed ? (remembered ? "另一标签页已更换登录，请刷新后重新解锁。" : "另一标签页已更换登录，本机学习记录已保留。") :
        "另一标签页已退出，本机学习记录已保留。";
      if (!api) {
        if (!status && detail.startsWith("另一标签页已更换登录")) report("", hint);
        return false;
      }
      disconnect().close();
      report("", hint);
      return false;
    }
    function checkLogin() {
      const saved = preferred(addressKey);
      if (!api || saved === binding) return true;
      return dropOtherTab(Boolean(saved), Boolean(service(saved)));
    }
    function publishLogin(origin) {
      sessionEpoch = origin === null ? "" : crypto.randomUUID();
      const marker = origin === null ? "" : JSON.stringify(origin ? { origin, change: sessionEpoch } : { change: sessionEpoch });
      const stored = prefer(addressKey, marker);
      if (origin !== null) binding = stored ? marker : preferred(addressKey);
      channel?.postMessage({ epoch: sessionEpoch, changed: origin !== null, remembered: Boolean(origin) });
      return stored;
    }
    if (channel) channel.onmessage = ({ data }) => {
      if (data?.epoch !== sessionEpoch) dropOtherTab(Boolean(data?.changed), Boolean(data?.remembered));
    };
    root.addEventListener("storage", event => {
      if (event.key === addressKey || event.key === null) checkLogin();
      if (event.key === autoKey && event.newValue === "off") stopAuto();
    });
    root.addEventListener("pageshow", checkLogin);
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
      const current = () => api === active && checkLogin() && !!active.account && (!auto || (automatic && !c.autoSync));
      try {
        autoPending = false;
        report("待同步", "正在核对档案…");
        saveState();
        const io = {
          read, current, commit, choose: options => dialog(() => choose(options)), ready: canRun,
          backup: text => root.VerbaStudyTools.download(text, "verba-before-restore-" + Date.now() + ".encrypted.json", "application/json"),
          confirm: async (s, result, remote, retries) => {
            const currentLocal = read();
            const list = Object.entries(labels).map(([field, title]) => {
              const count = doc => {
                const rows = field === "vocabulary" ? doc?.snapshot.vocabulary : Object.values(doc?.web_records?.[field] || {});
                return rows?.filter(row => !row.deleted).length || 0;
              };
              return [title, [currentLocal, remote, result].map(count).join(" → ")];
            });
            return ask({
              title: version ? "历史恢复预览" : "Verba 云同步预览",
              message: (retries ? "档案已变化，已重新计算。" : "") +
                (version ? "会先下载当前本机加密备份，再把选中记录作为新修改合并。请保留备份。" :
                  "本机会把当前学习档案合并到此账号。请确认这些记录属于你，确认前不会写入学习档案。"),
              details: [["记录概览", "本机 → 云端 → 合并后"], ...list,
                ["本机变化", "新增 " + s.added + " · 更新 " + s.updated + " · 移除 " + s.deleted],
                ["云端移除", s.remoteDeleted + " 条"],
                ["同一条内容不同", s.conflicts + " 条"]],
              confirmLabel: version ? "备份并恢复" : "确认合并",
            });
          },
        };
        const execute = () => cloud.synchronize(active, entered, io, { automatic: auto, version, repeat });
        const outcome = navigator.locks ? await navigator.locks.request("vf-cloud:" + active.account, execute) : await execute();
        if (!current()) return;
        if (!outcome) { report(currentStatus(), "已取消，未提交预览。"); return; }
        if (auto && !canRun()) { autoPending = true; report("待同步", "编辑完成后将继续自动同步。"); return; }
        if (!pass) automatic = !c.autoSync && preferred(autoKey) !== "off";
        pass = entered;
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
        if (!current()) return;
        if (error.code === "editing" || error.code === 0 || error.code >= 500 || error.code === 429) {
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
        if (autoPending) schedule();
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
        report("待同步", "登录已恢复。请用同步口令解锁档案。");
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
    root.addEventListener("online", resume);
    queueMicrotask(resume);
    function mount(panel, heading) {
      panel.innerHTML = '<summary>Verba 账号</summary>' +
        '<form data-login method="post" novalidate>' +
        '<div id="vf-mode" role="group" aria-label="账号操作">' +
        '<button type="button" class="btn-quiet" data-mode="login">账号登录</button>' +
        '<button type="button" class="btn-quiet" data-mode="register">注册 / 重设</button>' +
        '<button type="button" class="btn-quiet" data-mode="pair">设备配对</button></div>' +
        '<p class="muted" data-hint hidden></p><p data-target hidden></p>' +
        '<div class="form-grid"><label for="vf-user">用户名</label>' +
        '<input id="vf-user" class="input-control" autocapitalize="none" spellcheck="false" maxlength="32" enterkeyhint="next">' +
        '<label for="vf-password">登录密码</label><input id="vf-password" class="input-control" type="password">' +
        '<label for="vf-again">确认登录密码</label><input id="vf-again" class="input-control" type="password" autocomplete="new-password">' +
        '<label for="vf-code">邀请、配对或恢复码</label><input id="vf-code" class="input-control" type="password" autocomplete="off"></div>' +
        '<label class="cloud-auto-sync" data-remember><input id="vf-remember" type="checkbox" checked> 保持登录（公用设备请取消）</label>' +
        '<p data-temporary class="muted" hidden>备用站仅本次登录。需要保持登录时请使用 <a href="https://red2blue.xyz/" target="_blank" rel="noopener noreferrer">正式站</a>。两站的本机记录独立保存。</p>' +
        '<button type="submit" id="vf-join" class="btn-primary">登录</button>' +
        '<details id="vf-advanced"><summary>高级设置</summary>' +
        '<p class="muted">仅自建服务需要更改地址。更改地址会清空密码和验证码。</p>' +
        '<div class="form-grid"><label for="vf-url">服务地址</label>' +
        '<input id="vf-url" class="input-control" type="url" autocomplete="off" placeholder="https://… 或本机回环地址">' +
        '<label for="vf-name">设备名称</label><input id="vf-name" class="input-control" maxlength="48" value="网页浏览器" autocomplete="off"></div>' +
        '<button type="button" id="vf-reset" class="btn-quiet">恢复默认设置</button></details></form>' +
        '<div class="row" data-actions hidden><button id="vf-complete" class="btn-primary" hidden>完成配对</button>' +
        '<button id="vf-leave" class="btn-quiet" hidden>退出本机</button></div>' +
        '<p class="muted" id="vf-detail" role="status"></p><div data-connected hidden>' +
        '<p data-device></p><div class="form-grid"><label for="vf-secret">同步口令</label>' +
        '<input id="vf-secret" class="input-control" type="password" autocomplete="new-password" placeholder="仅在本机解密">' +
        '<label for="vf-repeat">首次创建请再次输入</label><input id="vf-repeat" class="input-control" type="password" autocomplete="new-password"></div>' +
        '<label class="cloud-auto-sync"><input id="vf-auto" type="checkbox"> 自动同步（当前标签页，先确认一次合并）</label>' +
        '<div class="row"><button id="vf-sync" class="btn-primary">预览并同步</button><button id="vf-history" class="btn-secondary">历史版本</button>' +
        '<button id="vf-pair" class="btn-secondary">生成配对码</button><button id="vf-devices" class="btn-quiet">设备与申请</button></div>' +
        '<div class="vf-list" data-list></div></div>';
      const get = selector => panel.querySelector(selector);
      const list = get("[data-list]");
      const addButton = (title, task) => {
        const button = document.createElement("button");
        button.className = "btn-secondary";
        button.textContent = title;
        button.onclick = handle(task);
        list.append(button);
      };
      let busy = false, mode = "login";
      const url = get("#vf-url");
      const defaultService = cloud.defaultService(root.location);
      const advanced = get("#vf-advanced");
      url.value = service(preferred(addressKey)) || defaultService;
      advanced.open = !url.value;
      function loginPreference() {
        const standard = !!defaultService && url.value.trim() === defaultService;
        const temporary = cloud.temporaryLogin(root.location, url.value);
        get("[data-remember]").hidden = temporary;
        get("#vf-remember").disabled = temporary;
        get("#vf-remember").checked = rememberLogin && !temporary;
        get("[data-temporary]").hidden = !temporary || !!api?.account || !!api?.awaiting;
        get("#vf-user").autocomplete = standard ? "username" : "off";
        get("#vf-password").autocomplete = !standard ? "off" : mode === "register" ? "new-password" : "current-password";
        const target = get("[data-target]");
        target.hidden = standard;
        if (!standard) {
          try { target.textContent = "自定义服务 · " + new URL(cloud.endpoint(url.value)).origin; }
          catch { target.textContent = "请在高级设置中填写可信的同步服务地址。"; }
        }
      }
      function clearCredentials() {
        get("#vf-password").value = get("#vf-again").value = get("#vf-code").value = "";
      }
      url.oninput = () => { clearCredentials(); loginPreference(); };
      get("#vf-reset").onclick = () => {
        if (url.value !== defaultService) clearCredentials();
        url.value = defaultService;
        get("#vf-name").value = get("#vf-name").defaultValue;
        advanced.open = !defaultService;
        loginPreference();
      };
      get("#vf-remember").onchange = e => { rememberLogin = e.target.checked; };
      function selectMode(value) {
        mode = value;
        const login = mode === "login", register = mode === "register";
        for (const b of panel.querySelectorAll("[data-mode]")) b.setAttribute("aria-pressed", String(b.dataset.mode === mode));
        get("[data-hint]").hidden = login;
        get("[data-hint]").textContent = register ? "新账号使用邀请码，重设密码使用恢复码。登录密码和同步口令请分开设置。" :
          "在已登录的设备上生成配对码，或使用邀请码连接。";
        get("#vf-user").placeholder = register ? "3–32 个字，支持中文" : "输入用户名";
        get("#vf-password").placeholder = register ? "15–128 个字符" : "输入登录密码";
        get("#vf-password").enterKeyHint = login ? "go" : "next";
        for (const [id, hidden] of Object.entries({ user: !login && !register, password: !login && !register,
          again: !register, code: login })) {
          get("#vf-" + id).hidden = get('[for="vf-' + id + '"]').hidden = hidden;
        }
        get('[for="vf-code"]').textContent = register ? "邀请码或恢复码" : "邀请、配对或恢复码";
        clearCredentials();
        get("#vf-join").textContent = login ? "登录" : register ? "注册或重设密码" : "连接设备";
        loginPreference();
      }
      for (const b of panel.querySelectorAll("[data-mode]")) {
        b.onclick = () => { if (mode !== b.dataset.mode) selectMode(b.dataset.mode); };
      }
      selectMode("login");
      clearPanel = () => {
        selectMode("login");
        advanced.open = !url.value;
        get("#vf-secret").value = get("#vf-repeat").value = get("#vf-user").value = "";
        list.replaceChildren();
      };
      renderStatus = () => {
        if (!panel.isConnected) return;
        const linked = !!api?.account;
        heading.querySelector("h1").textContent = linked ? "云端互通" : api?.awaiting ? "设备配对" : "登录与注册";
        heading.querySelector(".page-sub").textContent = linked ? "首次合并后自动加密保存，离线也能学习。" :
          api?.awaiting ? "请在原设备上批准配对。" : "登录后可跨设备同步，跳过登录也能在本机学习。";
        panel.open ||= linked || !!api?.awaiting;
        get("[data-connected]").hidden = !linked;
        loginPreference();
        get("[data-login]").hidden = linked || !!api?.awaiting;
        get("[data-actions]").hidden = !linked && !api?.awaiting;
        get("#vf-leave").hidden = !linked && !api?.awaiting;
        get("#vf-complete").hidden = !api?.awaiting;
        get("#vf-auto").checked = automatic;
        get("#vf-auto").disabled = !pass || busy;
        const origin = linked ? new URL(api.base).origin : "";
        get("[data-device]").textContent = linked ? (origin === defaultService ? "已登录" : origin) + " · 档案 " + api.account.slice(0, 8) : "";
        get("#vf-detail").textContent = [currentStatus(), detail].filter(Boolean).join(" · ");
        get("#vf-secret").placeholder = pass ? "本次已解锁" : "仅在本机解密";
        panel.querySelectorAll("button, [data-login] input:not(#vf-remember)").forEach(b => { b.disabled = busy || gate.busy || restoring; });
      };
      function handle(fn) {
        return async () => {
          if (busy || gate.busy || restoring || !checkLogin()) return;
          const active = api;
          busy = true;
          renderStatus();
          try { await fn(); }
          catch (error) { if (!active || api === active) report("需要处理", error.message); }
          finally { busy = false; renderStatus(); }
        };
      }
      const join = handle(async () => {
        if (api) return;
        const method = mode, code = method === "login" ? undefined : get("#vf-code").value.trim();
        const name = get("#vf-name").value.trim(), username = get("#vf-user").value.trim();
        const password = get("#vf-password").value;
        if (method !== "pair" && (!username || !password)) throw Error("请填写用户名和登录密码。");
        if (method === "pair" && !code) throw Error("请输入配对码、邀请码或恢复码。");
        if (method === "register" && password !== get("#vf-again").value) throw Error("两次登录密码不一致。");
        let client;
        try {
          if (!name) throw Error("请在高级设置中填写设备名称。");
          client = cloud.connect(url.value);
        } catch (error) { advanced.open = true; throw error; }
        get("#vf-password").value = get("#vf-again").value = "";
        if (code?.startsWith("recover-") && !await ask({ title: "使用恢复码",
          message: "将撤销旧设备和旧登录密码。重设密码请使用注册入口和原用户名。仍需原同步口令才能解密。", confirmLabel: "恢复设备访问" })) return;
        const recovery = method === "pair" ? await client.join(code, name) : await client.signIn(username, password, name, code);
        api = client;
        let tempStored = true;
        if (client.awaiting) { binding = preferred(addressKey); sessionEpoch = markerId(binding); }
        else tempStored = publishLogin("");
        get("#vf-code").value = get("#vf-user").value = "";
        if (recovery) await ask({ title: "请单独保存恢复码",
          message: "只显示一次。它可以找回设备访问权，无法找回口令。", details: [["恢复码", recovery]], confirmLabel: "已妥善保存" });
        if (api !== client || !checkLogin()) return;
        const message = client.awaiting ? "请在原设备「设备与申请」中批准，再点完成配对。" :
          await remember(client, tempStored) + "输入口令以预览合并。";
        if (api === client) report("待同步", message);
      });
      get("[data-login]").onsubmit = async event => {
        event.preventDefault();
        await join();
        if (!api && detail) get("#vf-detail").scrollIntoView({ block: "nearest" });
      };
      get("#vf-complete").onclick = handle(async () => {
        const client = api;
        await client.complete();
        if (api !== client) return;
        const tempStored = publishLogin("");
        const message = await remember(client, tempStored);
        if (api === client) report("待同步", "配对完成，请输入口令。" + message);
      });
      get("#vf-leave").onclick = handle(async () => {
        const old = disconnect();
        if (!old.awaiting) publishLogin(null);
        try { await old.logout(); report("", "已退出，本机学习记录已保留。"); }
        catch { report("", "本机已退出。服务未确认撤销，请从另一台设备撤销。"); }
      });
      function manual(version) {
        const entered = get("#vf-secret").value || pass, repeat = get("#vf-repeat").value;
        get("#vf-secret").value = get("#vf-repeat").value = "";
        return run(false, version, entered, repeat);
      }
      get("#vf-sync").onclick = handle(() => manual());
      get("#vf-auto").onchange = async event => {
        if (!event.target.checked) { prefer(autoKey, "off"); stopAuto(); return; }
        if (c.autoSync) {
          if (!await ask({ title: "切换自动同步通道", message: "将停用原通道的自动同步，保留其档案。",
            confirmLabel: "切换到 Verba" })) { renderStatus(); return; }
          c.autoSync = false;
          try { saveState(); } catch { c.autoSync = true; renderStatus(); return; }
          document.getElementById("cloud-auto-sync").checked = false;
        }
        automatic = true;
        prefer(autoKey, "on");
        schedule();
      };
      get("#vf-pair").onclick = handle(async () => {
        const code = await api.pair();
        list.textContent = "配对码 " + code + " · 5 分钟内有效。新设备输入后，点「设备与申请」核对名称。";
      });
      const devices = async () => {
        const data = await api.devices();
        list.replaceChildren();
        for (const item of data.pending) addButton("批准配对 · " + item.name, async () => {
          if (await ask({ title: "批准新设备", message: "确认是你的设备「" + item.name + "」？", confirmLabel: "批准" })) {
            await api.approve(item.id); await devices();
            list.prepend("已批准，请在新设备上点「完成配对」。");
          }
        });
        for (const device of data.devices) {
          if (device.id === api.device) continue;
          addButton("撤销 · " + device.name + " · " + new Date(device.seen * 1000).toLocaleString(), async () => {
            if (await ask({ title: "撤销设备", message: "停止「" + device.name + "」访问云档案。本机记录仍会保留。",
              confirmLabel: "撤销" })) { await api.revoke(device.id); await devices(); }
          });
        }
        if (!list.children.length) list.textContent = "暂无其他设备或待批准申请。";
      };
      get("#vf-devices").onclick = handle(devices);
      get("#vf-history").onclick = handle(async () => {
        const history = await api.history();
        list.replaceChildren();
        if (!history.length) list.textContent = "还没有历史版本。";
        for (const row of history) addButton("查看第 " + row.version + " 版 · " + new Date(row.ts * 1000).toLocaleString() +
          " · " + Math.ceil(row.size / 1024) + " KiB · " + row.device.slice(0, 8), () => manual(row.version));
      });
      renderStatus();
    }
    return { mount, schedule, stopAuto, get status() { return currentStatus(); },
      get accountAction() { return api?.account ? "我的账号" : api?.awaiting ? "完成配对" : "登录"; },
      get automatic() { return automatic; } };
  }
  root.VerbaCloudPanel = { create };
})(window);
