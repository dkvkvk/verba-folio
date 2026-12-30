// Theme preferences, typography and reading display controls.
(function (root) {
  "use strict";

  function create({ state, skills, study, mergeSavedProgress, saveState, experience, navigate, bindAccountEntry,
                    renderPage, openWelcomeGuide, openSyncHelp }) {
    const themeQuery = window.matchMedia("(prefers-color-scheme: dark)");
    const themeNames = { system: "跟随系统", light: "浅色", dark: "墨砚暗色" };

    const FONT_ROLES = {
      ui: {
        ibm: ['"IBM Plex Sans","Microsoft YaHei UI","PingFang SC",sans-serif', "IBM Plex Sans + 微软雅黑"],
        inter: ['"Inter","Microsoft YaHei UI","PingFang SC",sans-serif', "Inter + 微软雅黑"],
        system: ['"Segoe UI","Microsoft YaHei UI","PingFang SC",sans-serif', "系统默认无衬线"],
      },
      display: {
        newsreader: ['"Newsreader","Noto Serif SC","Microsoft YaHei UI",serif', "Newsreader + 思源宋体"],
        inter: ['"Inter","Microsoft YaHei UI","PingFang SC",sans-serif', "Inter + 微软雅黑"],
        lora: ['"Lora","Noto Serif SC",serif', "Lora + 思源宋体"],
      },
      reading: {
        newsreader: ['"Newsreader","Noto Serif SC","Microsoft YaHei UI",serif', "Newsreader 期刊衬线"],
        literata: ['"Literata","Noto Serif SC",serif', "Literata 电子书衬线"],
        source_serif: ['"Source Serif 4","Noto Serif SC",serif', "Source Serif 4 人文衬线"],
      },
      mono: {
        ibm_mono: ['"IBM Plex Mono","Consolas",monospace', "IBM Plex Mono"],
        jetbrains: ['"JetBrains Mono","Consolas",monospace', "JetBrains Mono"],
      },
    };

    function applyAppearance() {
      const root = document.documentElement;
      const mode = themeMode();
      const scale = readingScale();
      root.dataset.readingScale = scale;
      document.querySelectorAll("[data-reading-scale]").forEach((control) => { control.value = scale; });
      root.dataset.preset = state.preset || "oxford";
      root.dataset.themeMode = mode;
      experience.writeAppearance(root.dataset.preset, mode, false);
      root.dataset.theme = experience.resolveTheme(mode);
      experience.syncThemeColor();
      document.querySelectorAll("[data-theme-toggle]").forEach((button) => {
        button.textContent = themeNames[mode];
        button.setAttribute("aria-label", "切换主题 · " + themeNames[mode]);
      });
      ["ui", "display", "reading", "mono"].forEach((role) => {
        const key = state.fonts[role];
        if (key && FONT_ROLES[role][key]) {
          root.style.setProperty(`--font-${role}`, FONT_ROLES[role][key][0]);
        } else {
          root.style.removeProperty(`--font-${role}`);
        }
      });
    }

    function themeMode() {
      return skills.setting(state.snapshot.vocab_study || { settings: {} }, "theme_mode");
    }

    function setTheme(mode, persist = true) {
      if (persist) mergeSavedProgress();
      window.VerbaVocabStudy.setSetting(study(), "theme_mode", mode);
      state.dark = false;
      if (persist) saveState();
      applyAppearance();
    }

    function toggleResolvedTheme(persist = true) {
      const current = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
      const next = current === "dark" ? "light" : "dark";
      setTheme(next, persist);
      const select = document.getElementById("set-dark");
      if (select) select.value = themeMode();
    }

    function readingScale() {
      return skills.setting(state.snapshot.vocab_study || { settings: {} }, "reading_scale");
    }

    function applyZen() {
      const active = Boolean(state.zen && ["workbench", "vocab"].includes(state.page));
      document.documentElement.toggleAttribute("data-zen", active);
      document.getElementById("zen-toolbar").hidden = !active;
      document.querySelectorAll("#page-root [data-zen-toggle]").forEach((control) => {
        control.setAttribute("aria-pressed", String(active));
        control.textContent = active ? "退出沉浸" : "沉浸书斋";
      });
    }

    function toggleZen() {
      if (!["workbench", "vocab"].includes(state.page)) navigate("vocab");
      state.zen = !state.zen;
      saveState();
      const focusWasExit = document.getElementById("zen-toolbar").contains(document.activeElement);
      applyZen();
      if (state.zen) document.querySelector("#zen-toolbar [data-zen-toggle]").focus({ preventScroll: true });
      else if (focusWasExit) document.querySelector("#page-root [data-zen-toggle]")?.focus({ preventScroll: true });
    }

    function renderSettings(root) {
      root.innerHTML = `
        <div class="page-header">
          <div>
            <h1 class="page-title">书斋设置</h1>
            <p class="page-sub">Web v${window.VerbaSync.VERSION}</p>
          </div>
        </div>

        <section class="card settings-account">
          <div><h2 class="card-title">我的账号</h2>
            <p class="muted">在手机和电脑间同步学习记录</p></div>
          <button id="settings-go-sync" class="btn-primary" type="button" data-account-entry>登录 / 注册</button>
        </section>
        <div class="card">
          <h2 class="card-title">外观与配色预设</h2>
          <div class="form-grid">
            <label for="set-preset">视觉预设</label>
            <select id="set-preset" class="select-control">
              <option value="oxford" ${state.preset === "oxford" ? "selected" : ""}>素笺暖白 · 墨色橘韵（默认）</option>
              <option value="notebook" ${state.preset === "notebook" ? "selected" : ""}>松烟暖纸 · 黛绿书斋</option>
              <option value="modern" ${state.preset === "modern" ? "selected" : ""}>晴空素青 · 极简通透</option>
            </select>

            <label for="settings-reading-scale">阅读字号</label>
            ${experience.readingPicker(readingScale(), "settings-reading-scale")}

            <label for="set-dark">明暗模式</label>
            <select id="set-dark" class="select-control">
              ${Object.entries(themeNames).map(([key, name]) => `<option value="${key}" ${themeMode() === key ? "selected" : ""}>${name}</option>`).join("")}
            </select>
          </div>
        </div>

        <details class="card" id="settings-fonts">
          <summary class="card-title" style="margin:0;">自定义字体搭配</summary>
          <div class="row space-between" style="margin-top:12px;">
            <span class="muted">按场景微调界面、标题与阅读字体</span>
            <button id="reset-fonts-btn" class="btn-quiet" type="button">恢复跟随预设</button>
          </div>
          <div class="form-grid" style="margin-top:12px;">
            ${[
              ["ui", "界面与选项字体"],
              ["display", "页面标题与大字头"],
              ["reading", "真题阅读与译文"],
              ["mono", "计时数字与代码"],
            ]
              .map(
                ([role, labelText]) => `
              <label for="font-${role}">${labelText}</label>
              <select id="font-${role}" class="select-control font-picker" data-role="${role}">
                <option value="">跟随当前预设</option>
                ${Object.entries(FONT_ROLES[role])
                  .map(
                    ([k, [, title]]) =>
                      `<option value="${k}" ${state.fonts[role] === k ? "selected" : ""}>${title}</option>`
                  )
                  .join("")}
              </select>`
              )
              .join("")}
          </div>
          <div class="preview-box">
            <div style="font-family:var(--font-display); font-size:20px; font-weight:700; color:var(--text);">素笺研习 · <span lang="en" style="font-family:var(--font-english); font-style:italic; color:var(--accent);">Verba Folio</span></div>
            <div style="font-family:var(--font-reading); font-size:15.5px; margin:6px 0;">The pursuit of clarity begins with attentive reading. 拾词温故，慎思笃行。</div>
            <div class="mono muted">00:45 / 25:00 · 正确率 92.5% · 第 47 题</div>
          </div>
        </details>

        <details class="card" id="settings-advanced">
          <summary class="card-title">高级设置</summary>
          <h3>听力音频来源</h3>
          ${window.VerbaListening.sourceMarkup("settings-audio")}
        </details>
        <div class="card">
          <h2 class="card-title">帮助与关于</h2>
          <p class="muted" style="margin-top:0;">随时重新查看首次引导，或了解如何通过 GitHub / JSON 与 Windows 桌面版互通记录。</p>
          <div class="row">
            <button id="settings-open-guide" class="btn-secondary" type="button">使用指引</button>
            <button id="settings-open-sync-help" class="btn-secondary" type="button">数据互传帮助</button>
          </div>
        </div>
      `;

      window.VerbaListening.bindSource(root, "settings-audio");
      document.getElementById("settings-open-guide").onclick = () => openWelcomeGuide();
      document.getElementById("settings-open-sync-help").onclick = () => openSyncHelp("overview");
      bindAccountEntry(document.getElementById("settings-go-sync"));

      document.getElementById("set-preset").onchange = (e) => {
        state.preset = e.target.value;
        saveState();
        applyAppearance();
      };
      document.getElementById("set-dark").onchange = (e) => setTheme(e.target.value);
      root.querySelectorAll(".font-picker").forEach((sel) => {
        sel.onchange = () => {
          state.fonts[sel.dataset.role] = sel.value;
          saveState();
          applyAppearance();
        };
      });
      document.getElementById("reset-fonts-btn").onclick = () => {
        state.fonts = { ui: "", display: "", reading: "", mono: "" };
        saveState();
        applyAppearance();
        renderPage();
      };
    }

    function cycleTheme() {
      const modes = ["system", "light", "dark"];
      setTheme(modes[(modes.indexOf(themeMode()) + 1) % modes.length]);
      const select = document.getElementById("set-dark");
      if (select) select.value = themeMode();
    }

    function bindTheme() {
      themeQuery.addEventListener("change", applyAppearance);
      window.addEventListener("storage", (event) => {
        if (event.key !== experience.APPEARANCE_KEY && event.key !== null) return;
        const stored = experience.readAppearance();
        if (stored.preset && stored.preset !== state.preset) state.preset = stored.preset;
        if (stored.mode && stored.mode !== themeMode()) {
          window.VerbaVocabStudy.setSetting(study(), "theme_mode", stored.mode);
        }
        applyAppearance();
        const presetSelect = document.getElementById("set-preset");
        if (presetSelect) presetSelect.value = state.preset;
        const darkSelect = document.getElementById("set-dark");
        if (darkSelect) darkSelect.value = themeMode();
      });
    }

    return { applyAppearance, applyZen, toggleZen, cycleTheme, setTheme, toggleResolvedTheme, readingScale, renderSettings, bindTheme };
  }

  root.VerbaAppAppearance = { create };
})(window);
