// Cloud and local backup interface.
(function (root) {
  "use strict";

  const modes = { gist: "GitHub 私密 Gist", repo: "GitHub 私有仓库", webdav: "WebDAV",
    gitee_repo: "Gitee 私有仓库", custom_http: "自定义 HTTP" };

  const categories = { vocabulary: "词卡", wrong: "待攻克错题", mistakeTags: "错因标注",
    compositions: "写译习作", examSims: "全真模考", videoLinks: "视频绑定", highlights: "高亮摘抄" };

  function refreshOverview(state) {
    const panel = document.getElementById("archive-overview");
    if (!panel) return;
    const data = window.VerbaSync.archiveOverview(state.snapshot, state.webRecords, state.cloud.lastSyncAt);
    const size = data.bytes < 1024 ** 2 ? (data.bytes / 1024).toFixed(1) + " KiB" : (data.bytes / 1024 ** 2).toFixed(1) + " MiB";
    const last = data.lastSyncAt ? new Date(data.lastSyncAt * 1000).toLocaleString("zh-CN") : "尚未同步";
    for (const key of Object.keys(categories)) panel.querySelector("[data-count=" + key + "]").textContent = data[key];
    panel.querySelector("[data-size]").textContent = size;
    panel.querySelector("[data-last]").textContent = last;
  }

  function confirmImport(file, input, {incoming, deleted, merged}) {
    const names = { ...categories, wrong: "错题", mastery: "掌握状态", attempts: "作答记录", notes: "笔记", bookmarks: "收藏" };
    const details = Object.entries(names).flatMap(([key, label]) => {
      const {added = 0, updated = 0} = incoming[key] || {};
      if (!added && !updated && !["vocabulary", "wrong", "compositions", "examSims"].includes(key)) return [];
      const removed = deleted[key] ? "（含移除 " + deleted[key] + "）" : "";
      return [[label, "新增 " + added + " · 更新 " + updated + removed]];
    });
    const sessions = merged.snapshot.study?.sessions?.length;
    if (sessions) details.push(["桌面练习", "合并后共 " + sessions + " 次"]);
    return window.VerbaExperience.ask({
      title: "导入前变更预览", message: "将合并「" + file.name + "」。同一条记录按同步规则保留较新的内容。取消后本机档案不变。",
      details, confirmLabel: "确认合并", trigger: input,
    });
  }

  function createController(state, { saveState, applyAppearance, updateSyncBadge, mergeSavedProgress, canSync }) {
    const sync = window.VerbaSync;
    const c = state.cloud;
    const gate = sync.createSyncGate();
    const verba = root.VerbaCloudPanel.create(state, { gate, saveState, mergeSavedProgress, applyAppearance,
      updateSyncBadge, refreshOverview, canSync });
    let timer;

    function applyRemote(remote) {
      const merged = sync.mergeState(state.snapshot, state.webRecords, remote.payload);
      const before = [state.snapshot, state.webRecords];
      [state.snapshot, state.webRecords] = [merged.snapshot, merged.web_records];
      try { saveState(); }
      catch (error) {
        [state.snapshot, state.webRecords] = before;
        throw error;
      }
      applyAppearance();
      refreshOverview(state);
    }

    async function synchronize(cfg, initialRemote, stillCurrent = () => true) {
      if ((cfg.mode === "gist" || cfg.mode === "repo") && !cfg.user) cfg.user = (await sync.verifyRemote(cfg)).login;
      const remote = initialRemote || await sync.pullRemote(cfg);
      if (!stillCurrent()) return;
      cfg.gistId = remote.gist_id || cfg.gistId;
      applyRemote(remote);
      const revision = c.revision || 0;
      const payload = sync.buildPayload(state.snapshot, state.webRecords, cfg.user);
      const saved = await sync.pushRemote(cfg, payload, remote);
      cfg.gistId = saved.gist_id || cfg.gistId;
      c.lastSyncAt = Math.floor(Date.now() / 1000);
      sync.markSynced(c, sync.cloudTarget(cfg), revision, c.lastSyncAt);
      c.autoError = "";
      refreshOverview(state);
      return true;
    }

    function schedule() {
      clearTimeout(timer);
      verba.schedule();
      if (!c.autoSync || gate.busy || !navigator.onLine || document.hidden) return;
      timer = setTimeout(automatic, Math.max(750, gate.delay()));
    }

    async function automatic() {
      if (!c.autoSync || !navigator.onLine || document.hidden || document.querySelector("dialog[open], #cloud-preview:not([hidden])")) return;
      const cfg = sync.cloudConfig(c);
      const target = sync.cloudTarget(cfg);
      if (!target || !gate.begin(true)) return;
      let completed = false;
      try {
        const current = () => c.autoSync && sync.cloudTarget(sync.cloudConfig(c)) === target && sync.cloudConfig(c).passphrase === cfg.passphrase;
        completed = await synchronize(cfg, undefined, current);
        if (completed && current() && (cfg.mode === "gist" || cfg.mode === "repo")) {
          c.gistId = cfg.gistId || "";
          c.user = cfg.user || "";
        }
        if (completed) saveState();
      } catch (error) {
        if (sync.cloudTarget(sync.cloudConfig(c)) === target) {
          c.autoError = target;
          updateSyncBadge();
        }
      } finally {
        gate.finish();
      }
      if (completed && sync.hasUnsynced(c, sync.cloudTarget(sync.cloudConfig(c)))) schedule();
    }
    return { gate, schedule, applyRemote, synchronize, verba };
  }

  function render(root, { state, openSyncHelp, saveState, showToast, applyAppearance, exportBackup, syncController, progressVersion }) {
    const c = state.cloud;
    root.innerHTML = `
      <div class="page-header vf-header">
        <h1 class="page-title">云端互通</h1>
        <div class="row">
          <button id="open-sync-help-page-btn" class="btn-secondary" type="button">同步帮助</button>
        </div>
        <p class="page-sub">首次合并后自动加密保存，离线也能学习。</p>
      </div>

      <div class="vf-overview">
      <details open class="card vf-cloud" id="vf-cloud"></details>
      <section id="archive-overview" class="card" aria-label="本机学习档案概览">
        <h2 class="card-title">本机学习档案概览</h2>
        <dl class="archive-counts">
          ${Object.entries(categories).map(([key, name]) => `<div><dt>${name}</dt><dd data-count="${key}"></dd></div>`).join("")}
          <div><dt>档案估算体积</dt><dd data-size></dd></div>
        </dl>
        <small class="muted">最近同步 <time data-last></time> · 体积不含题库和音频缓存</small>
      </section>
      </div>
      <details class="card vf-other" id="other-sync"><summary>更多备份方式</summary>
      <div class="sync-guide-strip">
        <div>
          <strong>第一次在多端同步？</strong>
          <span class="muted">选「私密 Gist」无需建仓库，生成一个 Token 即可与桌面版合并单词本与记录；也可不登录直接导出/导入 JSON。</span>
        </div>
        <div class="row">
          <button id="sync-strip-cloud-btn" class="btn-quiet" type="button">5 步配置 GitHub 同步</button>
          <button id="sync-strip-file-btn" class="btn-quiet" type="button">离线文件说明</button>
        </div>
      </div>

      <div class="card">
        <h2 class="card-title">其他存储设置</h2>
        <div class="form-grid cloud-form">
          <label for="cloud-mode">存储后端</label>
          <select id="cloud-mode" class="select-control">
            ${Object.entries(modes).map(([mode, name]) => `<option value="${mode}" ${c.mode === mode ? "selected" : ""}>${name}</option>`).join("")}
          </select>
          <label data-cloud-modes="webdav custom_http" for="cloud-url">同步 URL</label>
          <input data-cloud-modes="webdav custom_http" id="cloud-url" type="url" class="input-control" placeholder="https://" />
          <label data-cloud-modes="webdav" for="cloud-username">用户名</label>
          <input data-cloud-modes="webdav" id="cloud-username" class="input-control" autocomplete="off" />
          <label for="cloud-token" id="cloud-token-label">GitHub Token</label>
          <input id="cloud-token" type="password" autocomplete="off" class="input-control" />
          <div class="row cloud-token-links" data-cloud-modes="gist repo">
            <a id="token-help-link" class="repo-link" href="https://github.com/settings/tokens" target="_blank" rel="noopener">创建 GitHub Token ↗</a>
            <a class="repo-link" href="https://github.com/settings/tokens" target="_blank" rel="noopener">管理已有 Token ↗</a>
          </div>
          <label data-cloud-modes="gist" for="cloud-gist-id">Gist ID</label>
          <input data-cloud-modes="gist" id="cloud-gist-id" class="input-control" placeholder="首次同步可留空" />
          <label data-cloud-modes="repo gitee_repo" for="cloud-repo">私有仓库</label>
          <input data-cloud-modes="repo gitee_repo" id="cloud-repo" class="input-control" placeholder="owner/repo" />
          <label data-cloud-modes="repo gitee_repo" for="cloud-branch">分支</label>
          <input data-cloud-modes="repo gitee_repo" id="cloud-branch" class="input-control" />
          <label data-cloud-modes="webdav gitee_repo" for="cloud-path">同步文件</label>
          <input data-cloud-modes="webdav gitee_repo" id="cloud-path" class="input-control" placeholder="verba-folio-sync.json" />
          <label for="cloud-passphrase">同步口令（可选）</label>
          <input id="cloud-passphrase" class="input-control" type="password" autocomplete="new-password">
        </div>
        <label class="cloud-auto-sync"><input id="cloud-auto-sync" type="checkbox"> 自动静默同步（仅此设备）</label>

        <div class="row cloud-actions">
          <button id="cloud-verify-btn" class="btn-secondary">登录验证</button>
          <button id="cloud-sync-btn" class="btn-primary">双向同步</button>
          <button id="cloud-preview-btn" class="btn-secondary">预览合并差异</button>
          <button id="cloud-pull-btn" class="btn-secondary">仅拉取云端</button>
          <button id="cloud-push-btn" class="btn-secondary">仅上传网页端</button>
        </div>
        <p id="cloud-profile-hint" class="muted"></p>
      </div>

      </details>
      <p id="cloud-status-line" class="muted" role="status"></p>
      <section id="cloud-preview" class="card" aria-label="云同步差异" hidden>
        <h2 class="card-title">合并差异</h2>
        <div id="cloud-preview-summary" role="status"></div>
        <div class="row">
          <button id="cloud-confirm-btn" class="btn-primary" type="button">确认双向同步</button>
          <button id="cloud-cancel-btn" class="btn-quiet" type="button">取消</button>
        </div>
      </section>

      <div class="card">
        <div class="row space-between cloud-backup-heading">
          <h2 class="card-title">离线文件互传（兼容桌面端 JSON 备份）</h2>
          <button id="sync-file-help-btn" class="btn-quiet" type="button">文件互传注意事项</button>
        </div>
        <p class="muted">无需登录，可导入三端导出的明文或加密 JSON。选好文件后先预览变更，确认合并才会保存。</p>
        <div class="row">
          <button id="export-json-btn" class="btn-secondary">导出本地备份 JSON</button>
          <button id="export-encrypted-json-btn" class="btn-secondary" type="button">加密导出备份 JSON</button>
          <label class="btn-secondary cloud-backup-import">
            导入本地备份 JSON
            <input id="import-json-input" type="file" accept=".json" />
          </label>
        </div>
      </div>
    `;

    refreshOverview(state);
    document.getElementById("open-sync-help-page-btn").onclick = () => openSyncHelp("overview");
    document.getElementById("sync-strip-cloud-btn").onclick = () => openSyncHelp("cloud");
    document.getElementById("sync-strip-file-btn").onclick = () => openSyncHelp("file");
    document.getElementById("sync-file-help-btn").onclick = () => openSyncHelp("file");

    const find = (id) => root.querySelector(`#${id}`);
    const modeField = find("cloud-mode");
    syncController.verba.mount(find("vf-cloud"), root.querySelector(".vf-header"));
    const fields = {
      token: "cloud-token", passphrase: "cloud-passphrase", gistId: "cloud-gist-id", repo: "cloud-repo", branch: "cloud-branch",
      url: "cloud-url", username: "cloud-username", path: "cloud-path",
    };
    const statusLine = find("cloud-status-line");
    const sync = window.VerbaSync;
    const github = (mode) => mode === "gist" || mode === "repo";
    const drafts = new Map();
    const preview = find("cloud-preview");
    let prepared;
    const cancelPreview = () => { prepared = null; preview.hidden = true; };
    find("cloud-cancel-btn").onclick = cancelPreview;
    find("cloud-auto-sync").checked = c.autoSync === true;
    find("cloud-auto-sync").onchange = (event) => {
      if (event.target.checked) syncController.verba.stopAuto();
      c.autoSync = event.target.checked;
      saveState();
      syncController.schedule();
    };
    const readInputs = () => {
      const cfg = sync.cloudConfig(c);
      for (const [key, id] of Object.entries(fields)) {
        const input = find(id);
        if (!input.hidden) cfg[key] = key === "passphrase" ? input.value : input.value.trim();
      }
      return cfg;
    };
    const persist = (cfg, savePassphrase = true) => {
      const { passphrase, ...profile } = cfg;
      if (savePassphrase) c.passphrases = { ...c.passphrases, [cfg.mode]: passphrase || "" };
      if (github(cfg.mode)) {
        for (const key of ["token", "gistId", "repo", "branch", "user"]) c[key] = cfg[key] || "";
      } else {
        c.profiles = { ...c.profiles, [cfg.mode]: profile };
      }
      drafts.delete(cfg.mode);
      saveState();
    };
    const loadInputs = () => {
      const cfg = { ...sync.cloudConfig(c), ...drafts.get(c.mode) };
      root.querySelectorAll("[data-cloud-modes]").forEach((el) => {
        el.hidden = !el.dataset.cloudModes.split(" ").includes(c.mode);
      });
      for (const [key, id] of Object.entries(fields)) find(id).value = cfg[key] || "";
      if (github(c.mode) && window.VerbaGuide) find("token-help-link").href = window.VerbaGuide.tokenCreateUrl(c.mode);
      find("cloud-branch").placeholder = c.mode === "gitee_repo" ? "master" : "main";
      find("cloud-token-label").textContent = ({
        webdav: "应用密码", gitee_repo: "Gitee 私人令牌", custom_http: "Bearer Token（可选）",
      })[c.mode] || "GitHub Token";
      statusLine.textContent = "";
      find("cloud-profile-hint").textContent = cfg.user ? `已验证账号 @${cfg.user}`
        : (c.mode === "webdav" || c.mode === "custom_http")
          ? "网页版需要服务端开放 CORS。凭据仅保存在当前浏览器。"
          : "凭据仅保存在当前浏览器。";
    };
    modeField.onchange = () => {
      cancelPreview();
      drafts.set(c.mode, readInputs());
      c.mode = modeField.value;
      loadInputs();
      saveState();
    };
    loadInputs();

    const setStatus = (msg) => {
      statusLine.textContent = msg;
      if (statusLine.isConnected) showToast(msg);
    };
    const updateGist = (cfg, result) => {
      if (result.gist_id) {
        cfg.gistId = result.gist_id;
        find("cloud-gist-id").value = result.gist_id;
      }
    };
    const controls = ["verify", "pull", "push", "sync", "preview", "confirm"].map((id) => find(`cloud-${id}-btn`));
    const run = (work, persistInputs = true) => async () => {
      if (!navigator.onLine) { setStatus("当前离线，请联网后重试。现在可以使用下方的 JSON 文件互传。"); return; }
      if (!syncController.gate.begin()) { setStatus("正在同步，请稍候。"); return; }
      [modeField, ...controls, ...Object.values(fields).map(find)].forEach((el) => { el.disabled = true; });
      try {
        const cfg = readInputs();
        sync.validateCloudConfig(cfg);
        if (persistInputs) persist(cfg, false);
        await work(cfg);
      } catch (e) {
        setStatus(e.message);
      } finally {
        syncController.gate.finish();
        [modeField, ...controls, ...Object.values(fields).map(find)].forEach((el) => { el.disabled = false; });
      }
    };
    find("cloud-verify-btn").onclick = run(async (cfg) => {
      const user = await sync.verifyRemote(cfg);
      cfg.user = user.login;
      persist(cfg);
      setStatus(user.login ? `连接验证成功 · @${user.login}` : "连接验证成功。");
    });
    find("cloud-pull-btn").onclick = run(async (cfg) => {
      const res = await sync.pullRemote(cfg);
      updateGist(cfg, res);
      persist(cfg);
      if (!res.payload) {
        setStatus("云端尚无同步文件，可通过「双向同步」首次创建。");
        return;
      }
      syncController.applyRemote(res);
      setStatus(`已拉取并合并 · 词卡 ${state.snapshot.vocabulary.length} 条。`);
    });
    find("cloud-push-btn").onclick = run(async (cfg) => {
      const payload = sync.buildPayload(state.snapshot, state.webRecords, cfg.user);
      updateGist(cfg, await sync.pushRemote(cfg, payload));
      persist(cfg);
      setStatus(`已上传学习进度至${modes[cfg.mode]}。`);
    });
    const commit = async (cfg, remote) => {
      await syncController.synchronize(cfg, remote);
      if (cfg.gistId) find("cloud-gist-id").value = cfg.gistId;
      persist(cfg);
      setStatus("双向互通完成 · 共 " + state.snapshot.vocabulary.length + " 条词卡 · 网页作答 " + state.webRecords.attempts.length + " 次。");
    };
    find("cloud-sync-btn").onclick = run(async (cfg) => { cancelPreview(); await commit(cfg); });
    find("cloud-preview-btn").onclick = run(async (cfg) => {
      cancelPreview();
      const remote = await sync.pullRemote(cfg);
      const version = progressVersion();
      const changes = sync.diffSyncPreview(state.snapshot, state.webRecords, remote.payload);
      const names = { vocabulary: "词卡", highlights: "标注", compositions: "写译草稿", mastery: "错题掌握", videoLinks: "视频绑定", mistakeTags: "错因标签", examSims: "全真模考" };
      const summary = find("cloud-preview-summary");
      summary.replaceChildren();
      for (const [label, change] of [["合并到本地", changes.incoming], ["推送至远端", changes.outgoing]]) {
        const heading = document.createElement("h3");
        heading.textContent = label;
        const list = document.createElement("ul");
        for (const [field, count] of Object.entries(change)) {
          const row = document.createElement("li");
          row.textContent = names[field] + " · 新增 " + count.added + " · 更新 " + count.updated;
          list.append(row);
        }
        summary.append(heading, list);
      }
      prepared = { cfg: JSON.stringify(cfg), version, remote };
      preview.hidden = false;
      setTimeout(() => { if (!preview.hidden) find("cloud-confirm-btn").focus(); }, 0);
    }, false);
    find("cloud-confirm-btn").onclick = run(async (cfg) => {
      const item = prepared;
      cancelPreview();
      if (!item || item.cfg !== JSON.stringify(cfg) || item.version !== progressVersion()) {
        setStatus("同步配置或本地记录已变化，请重新预览。");
        return;
      }
      const current = await sync.pullRemote(cfg);
      if (JSON.stringify(current) !== JSON.stringify(item.remote) || item.version !== progressVersion()) {
        setStatus("同步记录已变化，请重新预览。");
        return;
      }
      await commit(cfg, current);
    }, false);

    document.getElementById("export-json-btn").onclick = exportBackup;

    document.getElementById("export-encrypted-json-btn").onclick = async (event) => {
      try {
        const entered = find("cloud-passphrase").value || await window.VerbaExperience.ask({
          title: "加密导出备份",
          message: "导入这份备份时需要同一口令。",
          label: "备份口令",
          confirmLabel: "加密导出",
          trigger: event.currentTarget,
        });
        if (!entered) { setStatus("已取消加密导出（未输入加密口令）。"); return; }
        const payload = sync.buildPayload(state.snapshot, state.webRecords, c.user);
        const text = await sync.serializeBackupAsync(payload, entered);
        window.VerbaStudyTools.download(text, `verba-folio-backup-${window.VerbaVocabStudy.localDay()}.encrypted.json`, "application/json");
        setStatus("已加密导出本地备份 JSON（AES-256-GCM）。");
      } catch (err) {
        setStatus(`加密导出失败：${err.message}`);
      }
    };

    document.getElementById("import-json-input").onchange = async (e) => {
      const input = e.currentTarget;
      const file = input.files && input.files[0];
      input.value = "";
      if (!file) return;
      try {
        if (file.size > 32 * 1024 * 1024) throw new Error("备份文件超过 32 MiB。");
        const text = await file.text();
        let passphrase = find("cloud-passphrase").value || "";
        let probe;
        try { probe = JSON.parse(text.replace(/^\uFEFF/, "")); } catch { /* Handled by parseBackupAsync. */ }
        let parsed;
        if (probe?.format === sync.ENCRYPTED_FORMAT && file.name.startsWith("verba-before-account-")) {
          parsed = await syncController.verba.readAccountBackup(text);
        }
        if (probe?.format === sync.ENCRYPTED_FORMAT && !passphrase && !parsed) {
          passphrase = await window.VerbaExperience.ask({
            title: "解密学习备份",
            message: "请输入导出备份时设置的口令。",
            label: "备份口令",
            confirmLabel: "解密并预览",
            trigger: input,
          });
          if (passphrase === null) { setStatus("已取消备份导入。"); return; }
        }
        parsed ||= await window.VerbaSync.parseBackupAsync(text, passphrase);
        if (!input.isConnected) return;
        const version = progressVersion();
        const before = state.snapshot, records = state.webRecords;
        const plan = sync.previewBackup(before, records, parsed);
        if (!await confirmImport(file, input, plan)) { setStatus("已取消备份导入。"); return; }
        if (!input.isConnected || version !== progressVersion() || syncController.gate.busy) {
          setStatus("本地记录已变化或正在同步，请重新选择文件预览。");
          return;
        }
        const { merged, incoming } = plan;
        const changed = incoming.vocabulary.added + incoming.vocabulary.updated;
        state.snapshot = merged.snapshot;
        state.webRecords = merged.web_records;
        try { saveState(); } catch (error) {
          state.snapshot = before;
          state.webRecords = records;
          if (error.name === "QuotaExceededError") throw new Error("浏览器存储空间不足，原有学习记录已保留。");
          throw error;
        }
        applyAppearance();
        refreshOverview(state);
        cancelPreview();
        setStatus(`已合并导入备份 · 新增或更新 ${changed} 张词卡 · 桌面练习 ${state.snapshot.study?.sessions.length || 0} 次 · 网页作答 ${state.webRecords.attempts.length} 次 · 掌握状态 ${state.webRecords.mastery.length} 条`);
      } catch (err) {
        setStatus(`导入失败：${err.message}`);
      }
    };
  }

  root.VerbaSyncPage = { render, createController, refreshOverview };
})(window);
