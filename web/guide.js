// First-run welcome guide & data-transfer help for Verba Folio Web Edition
(function () {
  const GUIDE_VERSION = 2;
  const RELEASES_URL = "https://github.com/dkvkvk/verba-folio/releases/latest";
  const NEW_REPO_URL = "https://github.com/new";
  const TOKENS_MANAGE_URL = "https://github.com/settings/tokens";
  const GITHUB_LOGIN_URL = "https://github.com/login";
  const GITHUB_SIGNUP_URL = "https://github.com/signup";

  function tokenCreateUrl(mode) {
    const scope = mode === "repo" ? "repo" : "gist";
    const desc = mode === "repo" ? "Verba%20Folio%20Sync%20(Repo)" : "Verba%20Folio%20Sync%20(Gist)";
    return `https://github.com/settings/tokens/new?scopes=${scope}&description=${desc}`;
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function ensureModalRoot() {
    let root = document.getElementById("guide-modal-root");
    if (!root) {
      root = document.createElement("div");
      root.id = "guide-modal-root";
      document.body.appendChild(root);
    }
    return root;
  }

  function mountModal(html, onClose) {
    const root = ensureModalRoot();
    let dialog = root.querySelector("dialog[open]");
    if (!dialog) {
      dialog = document.createElement("dialog");
      dialog.className = "modal-dialog";
      root.replaceChildren(dialog);
      const trigger = document.activeElement;
      dialog.addEventListener("close", () => {
        dialog.remove();
        if (typeof onClose === "function") onClose();
        if (trigger?.isConnected) trigger.focus({ preventScroll: true });
      }, { once: true });
      dialog.onclick = (event) => {
        if (event.target !== dialog) return;
        const rect = dialog.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right ||
            event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
      };
    }
    dialog.innerHTML = html;
    window.VerbaInstallers?.bind(dialog);
    const title = dialog.querySelector(".guide-title");
    title.id = "verba-guide-title";
    dialog.setAttribute("aria-labelledby", title.id);
    if (!dialog.open) dialog.showModal();
    (dialog.querySelector(".help-tab.active, #guide-next") || dialog.querySelector("button"))?.focus({ preventScroll: true });
    return () => dialog.close();
  }

  function actionLinkHtml(action) {
    if (!action) return "";
    if (action.href) {
      return `<a class="guide-inline-link" href="${escapeHtml(action.href)}" target="_blank" rel="noopener">${escapeHtml(action.label)}</a>`;
    }
    if (action.page) {
      return `<button type="button" class="guide-inline-link jump-page" data-go="${escapeHtml(action.page)}">${escapeHtml(action.label)}</button>`;
    }
    return "";
  }

  function tipCard(title, text, action = null) {
    return `
      <div class="guide-card">
        <div class="guide-card-head">
          <strong>${escapeHtml(title)}</strong>
          ${actionLinkHtml(action)}
        </div>
        <p class="muted">${escapeHtml(text)}</p>
      </div>
    `;
  }

  function stepCard(num, title, text, extraHtml = "") {
    return `
      <div class="guide-card">
        <div class="row" style="gap:8px; margin-bottom:4px;">
          <span class="guide-step-num">${num}</span>
          <strong>${escapeHtml(title)}</strong>
        </div>
        <p class="muted">${escapeHtml(text)}</p>
        ${extraHtml}
      </div>
    `;
  }

  function tipsBox(title, items, extraHtml = "") {
    return `
      <div class="tips-box">
        <strong>${escapeHtml(title)}</strong>
        <ul>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>
        ${extraHtml}
      </div>
    `;
  }

  function openWelcomeGuide(ctx) {
    // Close mobile sidebar drawer if open before spotlighting page targets.
    const sidebarEl = document.getElementById("sidebar");
    if (sidebarEl?.classList.contains("open")) {
      sidebarEl.classList.remove("open");
      document.getElementById("menu-toggle")?.setAttribute("aria-expanded", "false");
    }
    // Ensure Today page is visible so on-page targets (Smart Round, Three-Step tasks) exist.
    if (ctx && typeof ctx.navigate === "function" && !document.querySelector("[data-smart-round]")) {
      ctx.navigate("today");
    }

    const fullCatalog = window.VerbaAssetsConfig?.papers;
    const isMobile = () => window.innerWidth <= 920;
    const steps = [
      {
        desktopTarget: "#exam-select",
        mobileTarget: "#menu-toggle",
        preferSide: "right",
        mobileSide: "bottom",
        kicker: "先选目标考试",
        title: "在这里切换你的考试范围",
        body: "支持四级、六级与考研英语，选好后全站题库、高频词频与日课会自动聚焦到对应考试。",
        examPicker: true,
      },
      {
        desktopTarget: "[data-smart-round]",
        mobileTarget: "[data-smart-round]",
        preferSide: "bottom",
        mobileSide: "bottom",
        kicker: "每日一键开练",
        title: "选 10 / 15 / 20 分钟，开始「今日智能一轮」",
        body: "不知道今天先学什么？点这里自动串联「到期词卡 → 高频错题 → 阅读或写译」三步微任务，做完直接出本轮小结。",
      },
      {
        desktopTarget: '.nav-item[data-page="vocab"]',
        mobileTarget: '[data-step="0"]',
        preferSide: "right",
        mobileSide: "top",
        kicker: "背词与考频",
        title: "「拾词温故」背词书、刷真题高频词",
        body: "内置 12 本词书、168 套真题高频词表与 485 条熟词僻义，支持拼写、语境默写、听写与闪卡速刷。",
        go: { label: "立刻去背词 →", page: "vocab" },
      },
      {
        desktopTarget: '.nav-item[data-page="workbench"]',
        mobileTarget: "#go-practice-top",
        preferSide: "right",
        mobileSide: "bottom",
        kicker: "核心刷题区",
        title: "「研习案台」分大题精读 + 全真模考",
        body: fullCatalog
          ? "168 套历年真题按大题切换作答，支持全真考场模拟、76 套听力精听与跟读、三色荧光标注，以及交卷后查看 B 站视频讲解。"
          : "体验真题精读、分大题作答、三色荧光标注与划词收本，交卷后可查看解析与 B 站视频讲解。",
        go: { label: "打开研习案台 →", page: "workbench" },
      },
      {
        desktopTarget: '.nav-item[data-page="studio"]',
        mobileTarget: '[data-step="1"]',
        preferSide: "right",
        mobileSide: "top",
        kicker: "写译与复盘",
        title: "「写译专项」与错因定向提分",
        body: "491 道历年写作与翻译真题独立计时、高分表达一键插入、五维自评；错题可打错因标签定向组卷，也能在「学情析微」打印考前速记册。",
        go: { label: "进入写译工坊 →", page: "studio" },
      },
      {
        desktopTarget: '.nav-item[data-page="sync"]',
        mobileTarget: "#quick-sync-btn",
        preferSide: "right",
        mobileSide: "bottom",
        kicker: "三端无缝接力",
        title: "「云端互通」与命令面板（Ctrl+K）",
        body: "学习记录先保存在本机。登录后确认一次合并，就能与 Windows 和 Android 同步。已有独立口令的旧档案仍用原口令。",
        finalActions: true,
      },
    ];

    let step = 0;
    const total = steps.length;
    const trigger = document.activeElement;
    const oldLayer = document.getElementById("verba-tour-layer");
    if (oldLayer) oldLayer.remove();

    const layer = document.createElement("div");
    layer.id = "verba-tour-layer";
    layer.className = "tour-layer";
    layer.innerHTML = `
      <div class="tour-backdrop" aria-hidden="true"></div>
      <div class="tour-spotlight" aria-hidden="true" hidden></div>
      <div class="tour-card" role="dialog" aria-modal="true" aria-labelledby="verba-guide-title" tabindex="-1">
        <div class="tour-arrow" aria-hidden="true"></div>
        <div class="tour-card-inner"></div>
      </div>
    `;
    document.body.appendChild(layer);

    const spotlight = layer.querySelector(".tour-spotlight");
    const card = layer.querySelector(".tour-card");
    const arrow = layer.querySelector(".tour-arrow");
    const inner = layer.querySelector(".tour-card-inner");

    let rafId = 0;
    let activeTarget = null;

    const cleanup = (targetPage) => {
      cancelAnimationFrame(rafId);
      window.removeEventListener("resize", schedulePosition);
      window.removeEventListener("scroll", schedulePosition, true);
      document.removeEventListener("keydown", onKeyDown);
      if (activeTarget) activeTarget.classList.remove("tour-target-elevated");
      layer.remove();
      if (ctx && typeof ctx.markSeen === "function") ctx.markSeen();
      if (targetPage && ctx && typeof ctx.navigate === "function") {
        ctx.navigate(targetPage);
      } else if (trigger?.isConnected) {
        trigger.focus({ preventScroll: true });
      }
    };

    const resolveTarget = (item) => {
      const sel = isMobile() ? item.mobileTarget : item.desktopTarget;
      let el = sel ? document.querySelector(sel) : null;
      if (!el || !el.getClientRects().length) {
        const fallbackSel = isMobile() ? item.desktopTarget : item.mobileTarget;
        el = fallbackSel ? document.querySelector(fallbackSel) : null;
      }
      if (el && !el.getClientRects().length) el = null;
      return el;
    };

    const position = () => {
      const item = steps[step];
      const target = resolveTarget(item);
      if (activeTarget && activeTarget !== target) activeTarget.classList.remove("tour-target-elevated");
      activeTarget = target;

      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const margin = 12;
      const gap = 16;

      if (!target) {
        spotlight.hidden = true;
        arrow.hidden = true;
        card.dataset.side = "center";
        card.style.left = Math.max(margin, (vw - card.offsetWidth) / 2) + "px";
        card.style.top = Math.max(margin, (vh - card.offsetHeight) / 2) + "px";
        return;
      }

      target.classList.add("tour-target-elevated");
      const rect = target.getBoundingClientRect();
      const pad = 6;
      const sx = Math.max(4, rect.left - pad);
      const sy = Math.max(4, rect.top - pad);
      const sw = Math.min(vw - sx - 4, rect.width + pad * 2);
      const sh = Math.min(vh - sy - 4, rect.height + pad * 2);

      spotlight.hidden = false;
      spotlight.style.left = sx + "px";
      spotlight.style.top = sy + "px";
      spotlight.style.width = sw + "px";
      spotlight.style.height = sh + "px";

      const cw = card.offsetWidth;
      const ch = card.offsetHeight;
      const preferred = isMobile() ? item.mobileSide : item.preferSide;

      const fits = {
        right: sx + sw + gap + cw + margin <= vw,
        left: sx - gap - cw - margin >= 0,
        bottom: sy + sh + gap + ch + margin <= vh,
        top: sy - gap - ch - margin >= 0,
      };
      const order = [preferred, "right", "bottom", "top", "left"];
      const side = order.find((s) => fits[s]) || (sy + sh / 2 < vh / 2 ? "bottom" : "top");

      let left = 0;
      let top = 0;
      if (side === "right") {
        left = sx + sw + gap;
        top = sy + sh / 2 - ch / 2;
      } else if (side === "left") {
        left = sx - gap - cw;
        top = sy + sh / 2 - ch / 2;
      } else if (side === "bottom") {
        left = sx + sw / 2 - cw / 2;
        top = sy + sh + gap;
      } else {
        left = sx + sw / 2 - cw / 2;
        top = sy - gap - ch;
      }

      left = Math.max(margin, Math.min(left, vw - cw - margin));
      top = Math.max(margin, Math.min(top, vh - ch - margin));

      card.dataset.side = side;
      card.style.left = left + "px";
      card.style.top = top + "px";

      arrow.hidden = false;
      arrow.style.left = "";
      arrow.style.top = "";
      if (side === "right" || side === "left") {
        const targetMidY = rect.top + rect.height / 2;
        const offsetY = Math.max(22, Math.min(ch - 22, targetMidY - top));
        arrow.style.top = offsetY + "px";
      } else {
        const targetMidX = rect.left + rect.width / 2;
        const offsetX = Math.max(24, Math.min(cw - 24, targetMidX - left));
        arrow.style.left = offsetX + "px";
      }
    };

    const schedulePosition = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(position);
    };

    const onKeyDown = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        cleanup();
      } else if (event.key === "ArrowRight" && document.activeElement?.tagName !== "SELECT") {
        event.preventDefault();
        if (step + 1 < total) { step += 1; renderStep(); }
      } else if (event.key === "ArrowLeft" && document.activeElement?.tagName !== "SELECT") {
        event.preventDefault();
        if (step > 0) { step -= 1; renderStep(); }
      }
    };

    window.addEventListener("resize", schedulePosition);
    window.addEventListener("scroll", schedulePosition, true);
    document.addEventListener("keydown", onKeyDown);

    const renderStep = () => {
      const item = steps[step];
      const currentExam = ctx && ctx.getExam ? ctx.getExam() : "cet6";
      const pct = Math.round(((step + 1) / total) * 100);
      const dots = Array.from({ length: total }, (_, idx) =>
        `<button type="button" class="guide-dot ${idx === step ? "active" : ""}" data-tour-dot="${idx}" aria-label="跳到第 ${idx + 1} 步"></button>`
      ).join("");

      const examBlock = item.examPicker ? `
        <div class="tour-exam-picker">
          <div class="tour-exam-pills" role="group" aria-label="快速选择考试">
            ${[["cet4", "大学英语四级"], ["cet6", "大学英语六级"], ["kaoyan", "考研英语"]].map(([id, name]) =>
              `<button type="button" class="tour-exam-pill ${currentExam === id ? "active" : ""}" data-tour-exam="${id}">${name}</button>`
            ).join("")}
          </div>
          <select id="guide-exam-select" class="select-control" aria-label="考试范围" hidden>
            <option value="cet4" ${currentExam === "cet4" ? "selected" : ""}>大学英语四级</option>
            <option value="cet6" ${currentExam === "cet6" ? "selected" : ""}>大学英语六级</option>
            <option value="kaoyan" ${currentExam === "kaoyan" ? "selected" : ""}>考研英语</option>
          </select>
        </div>
      ` : "";

      const extraAction = item.go ? `
        <div class="tour-quick-jump">
          <button type="button" class="guide-inline-link jump-page" data-go="${escapeHtml(item.go.page)}">${escapeHtml(item.go.label)}</button>
        </div>
      ` : item.finalActions ? `
        <div class="row tour-quick-jump">
          <button type="button" class="btn-secondary" id="guide-open-sync-help">查看数据互传教程</button>
          <button type="button" class="guide-inline-link" id="guide-go-sync">前往云端互通 →</button>
        </div>
      ` : "";

      const dirGlyph = (side) => ({ right: "←", left: "→", bottom: "↑", top: "↓" }[side] || "✦");
      inner.innerHTML = `
        <div class="tour-progress"><span style="width:${pct}%"></span></div>
        <div class="tour-head">
          <span class="guide-kicker"><span class="tour-dir-badge" data-tour-dir aria-hidden="true">→</span>第 ${step + 1} / ${total} 步 · ${escapeHtml(item.kicker)}</span>
          <button type="button" class="btn-quiet tour-close" id="guide-close-x" aria-label="关闭">✕</button>
        </div>
        <h2 class="guide-title tour-title" id="verba-guide-title">${escapeHtml(item.title)}</h2>
        <p class="tour-body">${escapeHtml(item.body)}</p>
        ${examBlock}
        ${extraAction}
        <div class="tour-footer">
          <button type="button" class="btn-quiet" id="guide-skip" ${step === total - 1 ? 'style="visibility:hidden;"' : ""}>跳过指引</button>
          <div class="guide-dots">${dots}</div>
          <div class="row tour-nav-btns">
            <button type="button" class="btn-secondary" id="guide-prev" ${step === 0 ? "disabled" : ""}>上一步</button>
            <button type="button" class="btn-primary" id="guide-next">${step === total - 1 ? "开始学习" : "下一步 →"}</button>
          </div>
        </div>
      `;

      const target = resolveTarget(item);
      if (target) {
        const rect = target.getBoundingClientRect();
        if (rect.top < 20 || rect.bottom > window.innerHeight - 20) {
          target.scrollIntoView({ block: "center", behavior: "instant" });
        }
      }

      position();
      const dirBadge = inner.querySelector("[data-tour-dir]");
      if (dirBadge) dirBadge.textContent = dirGlyph(card.dataset.side);

      inner.querySelectorAll("[data-tour-exam]").forEach((btn) => {
        btn.onclick = () => {
          const val = btn.dataset.tourExam;
          if (ctx && typeof ctx.setExam === "function") ctx.setExam(val);
          const sel = document.getElementById("guide-exam-select");
          if (sel) sel.value = val;
          renderStep();
        };
      });

      inner.querySelectorAll("[data-tour-dot]").forEach((dot) => {
        dot.onclick = () => {
          step = Number(dot.dataset.tourDot);
          renderStep();
        };
      });

      inner.querySelectorAll(".jump-page").forEach((btn) => {
        btn.onclick = () => cleanup(btn.dataset.go);
      });

      inner.querySelector("#guide-close-x").onclick = () => cleanup();
      inner.querySelector("#guide-skip").onclick = () => cleanup();
      inner.querySelector("#guide-prev").onclick = () => {
        if (step > 0) { step -= 1; renderStep(); }
      };
      inner.querySelector("#guide-next").onclick = () => {
        if (step + 1 < total) { step += 1; renderStep(); }
        else cleanup();
      };

      const syncHelpBtn = inner.querySelector("#guide-open-sync-help");
      if (syncHelpBtn) {
        syncHelpBtn.onclick = () => {
          cleanup();
          openSyncHelp(ctx, "overview");
        };
      }
      const goSyncBtn = inner.querySelector("#guide-go-sync");
      if (goSyncBtn) {
        goSyncBtn.onclick = () => cleanup("sync");
      }

      inner.querySelector("#guide-next")?.focus({ preventScroll: true });
    };

    renderStep();
  }

  function openSyncHelp(ctx, initialTopic = "overview") {
    let topic = initialTopic || "overview";
    const tabs = [
      ["overview", "怎么选"],
      ["cloud", "云端同步"],
      ["file", "离线 JSON 互传"],
      ["faq", "安全与常见问题"],
    ];

    const renderHelp = () => {
      const panels = {
        overview: `
          <p class="muted" style="margin-top:0;">把单词本、练习记录、网页作答与札记带到桌面版或另一台设备。所有合并都会保留较新内容，不会清空已有记录。</p>
          <div class="guide-grid">
            <div class="guide-card">
              <strong>方式一 · 云端双向同步</strong>
              <p class="muted">登录后点「开始同步」，确认本机记录属于你。首次合并后默认自动保存。旧档案请用原同步口令。</p>
              <div class="row" style="margin-top:8px;">
                <button type="button" class="guide-inline-link jump-tab" data-topic="cloud">其他通道配置 →</button>
                <button type="button" class="guide-inline-link jump-sync" data-go="sync">前往云端互通 →</button>
              </div>
            </div>
            <div class="guide-card">
              <strong>方式二 · 离线 JSON 文件互传</strong>
              <p class="muted">不配置 Token 也能导出和导入 .json 文件，适合单次备份、更换浏览器或与桌面版传词卡。</p>
              <div class="row" style="margin-top:8px;">
                <button type="button" class="guide-inline-link jump-tab" data-topic="file">查看文件互传说明 →</button>
                <button type="button" class="guide-inline-link jump-sync" data-go="sync">去导出 / 导入 →</button>
              </div>
            </div>
          </div>
          ${tipsBox("双端同步内容对照", [
            "单词本（拾词温故词卡）：网页版与桌面版完全双向合并，新词和较新的复习进度都会保留。",
            "桌面端真题练习记录：经云端或备份带到网页版后，会安全保留并在「学情析微」展示，回到桌面版不会丢失。",
            "网页作答、收藏与札记可以在多个浏览器之间同步，桌面端双向同步时也会保留这些记录。",
            "不会同步：完整题库与听力录音（在桌面版按需下载）、AI API Key 与云端凭据。主题与阅读字号可同步。",
          ])}
        `,
        cloud: `
          ${tipsBox("其他存储通道", [
            "WebDAV 填 HTTPS 目录或 JSON 文件、用户名和应用密码。Gitee 填私人令牌、owner/repo、分支和路径，默认 master。",
            "自定义 HTTP 填支持 GET / PUT JSON 的 HTTPS 地址，可用 Bearer Token。网页登录失败时，请检查 CORS 或使用桌面版直连。",
            "「有未同步变更」出现时，点侧栏或移动端顶栏的同步入口即可双向合并。",
          ])}
          <p class="muted" style="margin-top:0;">记录保存在你自己的 GitHub 账号下（默认自动创建私密 Gist 文件 <code class="mono">verba-folio-sync.json</code>），只有持有 Token 的设备能访问。</p>
          <div class="step-list">
            ${stepCard(
              1,
              "准备 GitHub 账号",
              "还没有账号可先在 github.com 免费注册并登录。",
              `<div class="row" style="margin-top:8px;">
                <a class="guide-inline-link" href="${GITHUB_LOGIN_URL}" target="_blank" rel="noopener">登录 GitHub ↗</a>
                <a class="guide-inline-link" href="${GITHUB_SIGNUP_URL}" target="_blank" rel="noopener">免费注册 GitHub ↗</a>
              </div>`
            )}
            ${stepCard(
              2,
              "创建访问令牌（Token）",
              "两个按钮权限不同：默认「私密 Gist」只点蓝色按钮（仅勾选最小 gist 权限，建议向下滚一点即可看到 gist）；只有改用下方「私有仓库」方案时才点「创建仓库 Token」（勾选读写仓库的 repo 权限）。填写 Note、选好有效期后点底部「Generate token」，复制 ghp_ 开头的字符串（仅显示一次）。",
              `<div class="row" style="margin-top:8px;">
                <a class="btn-primary" style="text-decoration:none;" href="${tokenCreateUrl("gist")}" target="_blank" rel="noopener">创建 Gist Token（推荐 · 仅 gist 权限）↗</a>
                <a class="btn-secondary" style="text-decoration:none;" href="${tokenCreateUrl("repo")}" target="_blank" rel="noopener">创建仓库 Token（私有仓库用 repo）↗</a>
                <a class="guide-inline-link" href="${TOKENS_MANAGE_URL}" target="_blank" rel="noopener">管理已有 Token ↗</a>
              </div>`
            )}
            ${stepCard(
              3,
              "在当前网页版登录",
              "打开「云端互通」页面，存储后端选「GitHub 私密 Gist」，粘贴 Token 点「登录验证」。Gist ID 可留空。",
              `<div class="row" style="margin-top:8px;">
                <button type="button" class="btn-secondary jump-sync" data-go="sync">前往「云端互通」填写 →</button>
              </div>`
            )}
            ${stepCard(4, "首次双向同步", "点「双向同步（推荐）」。如果云端还没有同步文件，程序会自动创建一个私密 Gist 并上传。")}
            ${stepCard(
              5,
              "在桌面版或另一台设备登录",
              "Windows 桌面版打开「书斋设置 → 备份与同步 → 云端同步」，填入同一个 Token 后点「双向同步」。以后每次换设备前后各点一次「双向同步」即可。",
              `<div class="row" style="margin-top:8px;">
                <a class="guide-inline-link" data-installer href="${RELEASES_URL}" rel="noreferrer"><span>下载客户端</span></a>
              </div>`
            )}
          </div>
          ${tipsBox("各按钮的作用", [
            "双向同步（推荐）：先拉取云端并与本地合并，再把合并结果回传云端，日常只需点这个。",
            "仅拉取云端：只把云端记录合并到当前浏览器，不改写云端。",
            "仅上传网页端：直接用当前浏览器数据覆盖更新云端文件，适合首次初始化或确定以本端为准时。",
          ])}
          ${tipsBox(
            "改用私有仓库（可选）",
            [
              "若不想用 Gist，可先在 GitHub 新建一个 Private 仓库（如 yourname/verba-folio-data），并创建勾选 repo 权限的 Token。",
              "两边都将存储后端改为「GitHub 私有仓库」，填写相同的 owner/repo 和分支名（默认 main）即可。",
            ],
            `<div class="row" style="margin-top:8px;">
              <a class="guide-inline-link" href="${NEW_REPO_URL}" target="_blank" rel="noopener">前往 GitHub 新建私有仓库 ↗</a>
              <a class="guide-inline-link" href="${tokenCreateUrl("repo")}" target="_blank" rel="noopener">创建仓库 Token (repo) ↗</a>
            </div>`
          )}
        `,
        file: `
          <p class="muted" style="margin-top:0;">适合暂不方便使用 GitHub Token 时，手工导出 / 导入 <code class="mono">.json</code> 快照。</p>
          <div class="step-list">
            ${stepCard(
              1,
              "从桌面版传到网页版",
              "桌面版打开「书斋设置 → 备份与同步 → 导出备份」保存 .json；再到网页版「云端互通 → 离线文件互传」点「导入桌面端备份 JSON」选择该文件。",
              `<div class="row" style="margin-top:8px;">
                <button type="button" class="btn-secondary jump-sync" data-go="sync">前往「云端互通」导入 →</button>
              </div>`
            )}
            ${stepCard(
              2,
              "从网页版传到桌面版 / 另一浏览器",
              "网页版点「导出互通 JSON」下载 verba-folio-sync-日期.json；桌面版打开「书斋设置 → 备份与同步 → 导入并合并」（或另一浏览器点导入）即可合并。",
              `<div class="row" style="margin-top:8px;">
                <button type="button" class="btn-secondary jump-sync" data-go="sync">前往「云端互通」导出 →</button>
              </div>`
            )}
          </div>
          ${tipsBox("文件互传注意事项", [
            "所有导入均为「合并」，本地原有词卡与记录不会被清空。",
            "如果备份里包含桌面端真题练习记录，目标桌面端需先在「真题文库」下载题库才能合并练习历史；仅迁移词卡随时都可以导入。",
            "在桌面版两台 Windows 电脑面对面互传，也可以直接在桌面版使用「局域网同步」（同 Wi‑Fi 一次性配对码直传，无需文件也无需 GitHub）。",
          ])}
        `,
        faq: `
          <div class="step-list">
            ${tipsBox(
              "Token 安全性",
              [
                "网页版 Token 仅保存在当前浏览器的 localStorage，请求直接发往 api.github.com，不经过任何第三方中转服务器。",
                "Windows 桌面版使用系统 DPAPI 对 Token 加密后保存在本机。",
                "如在公用/网吧电脑使用，结束后请清除 Token 或浏览器站点数据；不再需要时可在 GitHub Settings → Developer settings → Personal access tokens 吊销。",
              ],
              `<div class="row" style="margin-top:8px;">
                <a class="guide-inline-link" href="${TOKENS_MANAGE_URL}" target="_blank" rel="noopener">前往 GitHub 管理 / 吊销 Token ↗</a>
              </div>`
            )}
            ${tipsBox("常见报错排查", [
              "401 / Token 无效或已过期：检查是否完整复制了 Token（无多余空格），或是否已过期 / 被吊销。",
              "404 / 未找到：使用私有仓库时检查 owner/repo 拼写和分支名（main / master），并确认 Token 勾选了 repo 权限。",
              "403 / 权限不足或限流：确认 Token 权限范围（Gist 模式需 gist，仓库模式需 repo），或稍等几分钟再同步。",
              "浏览器请求失败（Failed to fetch）：当前网络无法直接访问 GitHub API，可检查网络环境或先使用离线 JSON 互传。",
            ])}
          </div>
        `,
      };

      const dismiss = mountModal(`
        <div class="modal-header">
          <div>
            <h2 class="guide-title" style="font-size:22px; margin:0;">数据互传帮助</h2>
            <p class="muted" style="margin:2px 0 0;">跨设备、桌面端与网页版的数据互通说明</p>
          </div>
          <button type="button" class="btn-quiet" id="help-close-x" aria-label="关闭">✕</button>
        </div>
        <div class="help-tabs" role="tablist">
          ${tabs
            .map(
              ([id, label]) =>
                `<button type="button" class="help-tab ${id === topic ? "active" : ""}" data-tab="${id}">${escapeHtml(label)}</button>`
            )
            .join("")}
        </div>
        <div class="modal-body">${panels[topic] || panels.overview}</div>
        <div class="modal-footer">
          <button type="button" class="btn-quiet" id="help-go-sync">前往「云端互通」页面</button>
          <button type="button" class="btn-primary" id="help-ok">知道了</button>
        </div>
      `);

      document.getElementById("help-close-x").onclick = dismiss;
      document.getElementById("help-ok").onclick = dismiss;
      document.getElementById("help-go-sync").onclick = () => {
        dismiss();
        if (ctx && typeof ctx.navigate === "function") ctx.navigate("sync");
      };
      document.querySelectorAll(".jump-sync").forEach((btn) => {
        btn.onclick = () => {
          dismiss();
          if (ctx && typeof ctx.navigate === "function") ctx.navigate(btn.dataset.go || "sync");
        };
      });
      document.querySelectorAll(".help-tab").forEach((btn) => {
        btn.onclick = () => {
          topic = btn.dataset.tab;
          renderHelp();
        };
      });
      document.querySelectorAll(".jump-tab").forEach((btn) => {
        btn.onclick = () => {
          topic = btn.dataset.topic;
          renderHelp();
        };
      });
    };

    renderHelp();
  }

  window.VerbaGuide = {
    GUIDE_VERSION,
    RELEASES_URL,
    NEW_REPO_URL,
    TOKENS_MANAGE_URL,
    tokenCreateUrl,
    openWelcomeGuide,
    openSyncHelp,
  };
})();
