// Paper navigation, reading, listening and objective practice.
(function (root) {
  "use strict";

  function elapsedLabel(ms) {
    const seconds = Math.max(0, Math.ceil(ms / 1000));
    return [Math.floor(seconds / 60), seconds % 60].map((n) => String(n).padStart(2, "0")).join(":");
  }

  function practiceSections(paper) {
    const sections = (paper.sections || []).map(part => ({ ...part, questions: [], tasks: [] }));
    const byId = new Map(sections.map(part => [part.id, part]));
    for (const row of paper.questions || []) byId.get(row.section_id)?.questions.push(row);
    for (const row of paper.tasks || []) byId.get(row.section_id)?.tasks.push(row);
    return sections;
  }

  function optionLayout(question) {
    if (question.options.length < 6) return "single";
    if (question.qtype === "match" || question.options.every((option) => /^[A-Z](?:[.、]\s*)?$/.test(option.trim()))) return "letters";
    const short = question.options.every((option) => /^[A-Z][.、]\s*\S+(?:\s+\S+){0,2}$/.test(option.trim()) && option.length <= 28);
    return short ? "chips" : "single";
  }

  // Keep both documents mounted while switching sides. This preserves selection,
  // scroll offsets and the browser's focus order without cloning question controls.
  function bindReader(grid, saved, onQuestion) {
    const source = grid.querySelector(".workbench-passage-card");
    const questions = grid.querySelector(".workbench-questions");
    const cards = [...questions.querySelectorAll(".question-box")];
    const controls = document.createElement("div");
    controls.className = "reader-switch";
    controls.innerHTML = `<button class="reader-grip" aria-label="拖动调整原文高度" role="separator"
      aria-orientation="horizontal" aria-valuemin="25" aria-valuemax="75"></button>
      <div class="reader-actions" role="group" aria-label="阅读布局">
        <button data-pane="passage">原文</button><button data-pane="split">分栏</button>
        <button data-pane="answers">答题</button>
        <button data-step="-1" aria-label="上一题">‹</button>
        <span aria-live="polite" aria-atomic="true"><b></b><small></small></span>
        <button data-step="1" aria-label="下一题">›</button>
      </div>`;
    grid.insertBefore(controls, questions);
    const grip = controls.querySelector(".reader-grip");
    const modes = controls.querySelectorAll("[data-pane]");
    const [prev, next] = controls.querySelectorAll("[data-step]");
    const mobile = matchMedia("(max-width: 959px)");
    // Growing a pane near its end clamps scrollTop. Retain the original offset until the user scrolls.
    function rememberPane(node, key) {
      if (node.clientHeight && node.scrollTop !== Math.min(saved[key] || 0, node.scrollHeight - node.clientHeight)) {
        saved[key] = node.scrollTop;
      }
    }
    function save() {
      rememberPane(source, "source");
      rememberPane(questions, "questions");
    }
    const initialHeight = matchMedia("(max-height: 740px)").matches ? 36 : 42;
    function change(mode, height = saved.height ?? initialHeight) {
      if (grid.dataset.pane) save();
      saved.mode = grid.dataset.pane = mode;
      saved.height = Math.round(Math.max(25, Math.min(75, height)));
      grid.style.setProperty("--reader-height", saved.height + "%");
      grip.setAttribute("aria-valuenow", saved.height);
      if (source.clientHeight) source.scrollTop = saved.source || 0;
      if (questions.clientHeight) questions.scrollTop = saved.questions || 0;
      for (const btn of modes) btn.setAttribute("aria-pressed", String(btn.dataset.pane === mode));
    }
    function indicator(index) {
      if (index < 0) return;
      saved.index = index;
      controls.querySelector("span b").textContent = "第 " + cards[index].id.replace("paper-question-", "") + " 题";
      controls.querySelector("span small").textContent = cards[index].dataset.feedback || "";
      prev.disabled = !index;
      next.disabled = index === cards.length - 1;
    }
    function jump(index) {
      if (!cards[index]) return;
      if (grid.dataset.pane === "passage") change("split");
      indicator(index);
      onQuestion(cards[index].dataset.uid);
      questions.scrollTop += cards[index].getBoundingClientRect().top - questions.getBoundingClientRect().top;
      saved.questions = questions.scrollTop;
      cards[index].focus({ preventScroll: true });
    }
    change(saved.mode || "split");
    indicator(Math.min(saved.index || 0, cards.length - 1));
    source.addEventListener("scroll", () => {
      if (mobile.matches) rememberPane(source, "source");
    }, { passive: true });
    for (const button of modes) button.onclick = () => change(button.dataset.pane);
    for (const button of [prev, next]) button.onclick = () => jump(saved.index + Number(button.dataset.step));
    questions.onscroll = () => {
      if (!mobile.matches || !questions.clientHeight) return;
      if (questions.scrollTop === Math.min(saved.questions || 0, questions.scrollHeight - questions.clientHeight)) return;
      saved.questions = questions.scrollTop;
      const top = questions.getBoundingClientRect().top + 28;
      const atEnd = questions.scrollTop > 0 && questions.scrollTop + questions.clientHeight >= questions.scrollHeight - 1;
      const index = atEnd ? cards.length - 1 : cards.findIndex(card => card.getBoundingClientRect().bottom > top);
      if (index >= 0 && index !== saved.index) {
        indicator(index);
        onQuestion(cards[index].dataset.uid);
      }
    };
    grip.onpointerdown = e => {
      if (e.isPrimary && e.button === 0) grip.setPointerCapture(e.pointerId);
    };
    grip.onpointermove = e => {
      if (!grip.hasPointerCapture(e.pointerId)) return;
      const bounds = grid.getBoundingClientRect();
      change("split", (e.clientY - bounds.top) * 100 / bounds.height);
    };
    grip.onkeydown = e => {
      if (!["ArrowUp", "ArrowDown"].includes(e.key)) return;
      e.preventDefault();
      change("split", saved.height + (e.key === "ArrowUp" ? -5 : 5));
    };
    return {
      save,
      showQuestion(card) {
        const index = cards.indexOf(card);
        if (!mobile.matches || index < 0) return false;
        jump(index);
        grid.scrollIntoView({ block: "nearest", behavior: "instant" });
        return true;
      },
      showText() { if (mobile.matches && saved.mode === "answers") change("passage"); },
    };
  }

  function centerSection(tabs, active) {
    if (!active || !tabs.clientWidth) return;
    tabs.scrollLeft += active.getBoundingClientRect().left - tabs.getBoundingClientRect().left -
      (tabs.clientWidth - active.offsetWidth) / 2;
  }

  // Fold only after scrolling the passage. Move the existing sheet with its
  // answers and jump handlers, and leave manually expanded tools open until the top.
  function bindReadingBar({ subbar, paired, meta, active, selected, query, saved }) {
    const tabs = active.parentElement;
    const source = paired.querySelector(".workbench-passage-card");
    const toggle = document.createElement("button");
    toggle.className = "reader-heading btn-quiet";
    toggle.type = "button";
    const paperName = document.createElement("span");
    const sectionName = document.createElement("span");
    sectionName.textContent = selected.title;
    const mode = document.createElement("small");
    mode.textContent = " · 自由研习";
    sectionName.append(mode);
    toggle.append(paperName, sectionName);
    subbar.append(toggle);
    function fold(value) {
      if (subbar.classList.contains("reader-folded") === value) return;
      subbar.classList.toggle("reader-folded", value);
      if (value) subbar.append(meta);
      else {
        tabs.after(meta);
        centerSection(tabs, active);
      }
    }
    function update(offset = source.scrollTop) {
      if (!query.matches || offset < 12) {
        if (offset < 12) saved.toolsPinned = false;
        fold(false);
      } else if (offset >= 72 && !saved.toolsPinned && !subbar.querySelector("details[open], :focus-visible") &&
        !meta.querySelector("details[open]") && !tabs.querySelector(":focus-visible")) {
        fold(true);
      }
    }
    toggle.onclick = () => {
      saved.toolsPinned = true;
      fold(false);
      active.focus({ preventScroll: true });
    };
    source.addEventListener("scroll", () => update(), { passive: true });
    return (label) => {
      paperName.textContent = label;
      toggle.setAttribute("aria-label", label + " · " + sectionName.textContent + "，展开试卷工具");
      update(saved.source || 0);
      if (query.matches && saved.source) source.scrollTop = saved.source;
    };
  }

  function create({ state, fullExam, mountVideo, mountMistakeTags, reviewAllowed = () => true, allPapers, allPapersForExam, paperByKey, readingScale, experience,
                    saveState, renderPage, escapeHtml, showToast, openPaperCommand, openAssistant, questionAiButtons,
                    bindQuestionAI, recordAnswer, startRedo, tools, skills, study, assistant,
                    collectorSpeech, mergeSavedProgress, routeChanged, back }, writing) {
    let mock = null;
    let mockTimer = null;
    let workshopOpen = false;
    let libraryOpen = false;
    let filtersOpen = false;
    let libQuery = "";
    let libExam = "";
    let libraryY = 0;
    const foldedYears = new Set();
    const deskPositions = new Map();
    let saveDesk = null;
    let reader = null;
    let detachHeader;
    let sectionId = "";
    function libraryFilters() {
      return { query: libQuery, year: libYear, exam: libExam || state.exam, status: libStatus,
        source: libSource, open: filtersOpen, folded: [...foldedYears] };
    }
    function route() {
      if (libraryOpen) return { library: true };
      return { key: state.activePaperKey, exam: state.exam, section: sectionId,
        overview: expandedPaper === state.activePaperKey, workshop: workshopOpen };
    }
    function restoreRoute(saved, filters) {
      if (saved.library && filters) {
        libQuery = filters.query;
        libYear = filters.year;
        libExam = filters.exam;
        libStatus = filters.status;
        libSource = filters.source;
        filtersOpen = filters.open;
        foldedYears.clear();
        for (const year of filters.folded) foldedYears.add(year);
      }
      if (saved.library || !allPapers().some(p => p.paper_key === saved.key)) {
        libraryOpen = true;
        return;
      }
      libraryOpen = false;
      state.exam = saved.exam;
      document.getElementById("exam-select").value = saved.exam;
      state.activePaperKey = saved.key;
      sectionId = saved.section;
      setPosition({ paper_key: saved.key }, sectionId);
      expandedPaper = saved.overview ? saved.key : "";
      workshopOpen = saved.workshop;
    }
    let libYear = "";
    let libStatus = "all";
    let libSource = "all";
    let listeningPanel = null;
    let disposeCollector = null;
    let printOverview = false;
    let expandedPaper = "";
    const noteDrafts = new Map();
    const focusedQuestions = new Map();
    const sectionStorage = "verba-folio-paper-sections";
    let positions;
    try { positions = new Map(Object.entries(JSON.parse(localStorage.getItem(sectionStorage)) || {})); }
    catch { positions = new Map(); }

    function setPosition(paper, id) {
      positions.set(paper.paper_key, id);
      try { localStorage.setItem(sectionStorage, JSON.stringify(Object.fromEntries(positions))); } catch {}
    }

    function scrollTo(node, block = "start") {
      node?.scrollIntoView({ block, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
    }

    function revealSection(paper, id, focus = true) {
      const changed = id !== (expandedPaper === paper.paper_key ? "all" : sectionId);
      expandedPaper = id === "all" ? paper.paper_key : "";
      if (id !== "all") {
        sectionId = id;
        setPosition(paper, id);
      }
      if (changed) routeChanged();
      renderPage();
      const root = document.getElementById("page-root");
      if (focus) {
        const button = [...root.querySelectorAll("[data-paper-section]")].find((node) => node.dataset.paperSection === id);
        button?.focus({ preventScroll: true });
        if (matchMedia("(max-width: 920px)").matches) {
          window.scrollTo({ top: 0, behavior: "instant" });
          button?.scrollIntoView({ inline: "nearest", block: "nearest", behavior: "instant" });
        } else scrollTo(root.querySelector(".paper-section-tabs"));
      }
    }

    function rememberQuestion(paper, question) {
      if (!mock && question) experience.rememberPosition?.(paper.exam, {
        kind:"question", key:paper.paper_key, uid:question.uid, number:question.q_no,
      });
    }

    function navigateQuestion(uid) {
      const paper = paperByKey(state.activePaperKey);
      const q = paper.questions.find((row) => row.uid === uid);
      const task = paper.tasks?.find((row) => row.uid === uid);
      if (task) writing.select(task.uid);
      if (q) {
        rememberQuestion(paper, q);
        focusedQuestions.set(paper.paper_key + ":" + q.section_id, q.uid);
      }
      const part = q?.section_id || task?.section_id || (uid?.endsWith("::dictation") ? "listening" : "");
      if (part && paper.sections?.some((row) => row.id === part)) revealSection(paper, part, false);
      const question = [...document.querySelectorAll(".question-box")].find((card) => card.dataset.uid === uid);
      const source = question || document.getElementById(task ? "workshop" : uid?.endsWith("::dictation") ? "workbench-listening" : "passage-area");
      if (question && reader?.showQuestion(question)) return;
      source?.focus({ preventScroll: true });
      scrollTo(source, "center");
    }

    function resumeAt(entry) {
      const paper = paperByKey(state.activePaperKey);
      if (entry.key !== paper.paper_key || mock) return;
      if (entry.kind === "question") {
        if (paper.questions.some(q => q.uid === entry.uid)) navigateQuestion(entry.uid);
        else showToast("原题已变更，已打开对应试卷。");
        return;
      }
      const part = paper.sections?.find(section => section.type === "listening");
      if (part) revealSection(paper, part.id, false);
      const shelf = document.getElementById("workbench-listening");
      if (!listeningPanel || !shelf) { showToast("此卷暂时没有可用的听力录音。"); return; }
      if (shelf.matches("details")) shelf.open = true;
      listeningPanel.resumeAt(entry.seconds);
      scrollTo(shelf, "start");
    }

    function locateHighlight(row) {
      const paper = paperByKey(state.activePaperKey);
      const parts = practiceSections(paper);
      const part = row.target === "transcript" ? parts.find((item) => item.type === "listening") :
        parts.find((item) => item.passages.some(([start, end]) => row.start >= start && row.end <= end));
      if (part) revealSection(paper, part.id, false);
      reader?.showText();
      return window.VerbaHighlights.locate(document.getElementById("page-root"), row);
    }

    function mockElapsed() {
      return mock.elapsed + (mock.started === null ? 0 : performance.now() - mock.started);
    }

    function pauseMock() {
      clearInterval(mockTimer);
      mockTimer = null;
      if (mock && mock.started !== null) {
        mock.elapsed = mockElapsed();
        mock.started = null;
      }
    }

    function finishMock(paper) {
      if (!mock || mock.report || !mock.begun) return;
      pauseMock();
      const rows = paper.questions.map((row) => ({ ...row, paper_key: paper.paper_key }));
      mock.report = tools.gradeRound(rows, mock.answers, Math.min(mock.elapsed, mock.limit));
      for (const item of mock.report.details) recordAnswer(item.row, item.chosen, true);
      saveState();
      renderPage();
    }

    function mockMarkup() {
      if (!mock) return "";
      const report = mock.report;
      if (report) {
        const missed = report.details.filter((item) => !item.correct);
        return `<section class="card mock-timer" id="mock-report"><h2 class="card-title">模拟复盘</h2>
          <p>总用时 ${elapsedLabel(report.elapsedMs)} · 平均每题 ${(report.averageMs / 1000).toFixed(1)} 秒 · 正确率 ${report.accuracy}%</p>
          ${missed.length ? `<ul>${missed.map(({ row, chosen }) => `<li><a data-report-question="${escapeHtml(row.uid)}" href="#paper-question-${row.q_no}">第 ${row.q_no} 题 · ${chosen ? "答错" : "未答"}</a></li>`).join("")}</ul>
            <button class="btn-primary" id="mock-redo">将错题加入重练</button>` : ""}</section>`;
      }
      return `<section class="card row mock-timer" aria-label="模拟计时">
        <label>限时 <input id="mock-minutes" class="input-control" type="number" min="1" max="180" value="${mock.limit / 60000}"
          ${mock.begun ? "disabled" : ""}> 分钟</label>
        <span id="mock-remaining" class="mono">剩余 ${elapsedLabel(mock.limit - mockElapsed())}</span>
        <button id="mock-toggle" class="btn-primary">${mock.started !== null ? "暂停" : mock.begun ? "继续" : "开始"}</button>
        <button id="mock-submit" class="btn-secondary" ${mock.begun ? "" : "disabled"}>交卷</button>
        </section>`;
    }

    function bindMock(paper) {
      clearInterval(mockTimer);
      if (!mock) return;
      if (mock.report) {
        for (const link of document.querySelectorAll("[data-report-question]")) link.onclick = (event) => {
          event.preventDefault();
          navigateQuestion(link.dataset.reportQuestion);
        };
        const button = document.getElementById("mock-redo");
        if (button) button.onclick = () => {
          const missed = mock.report.details.filter((item) => !item.correct);
          startRedo(missed.map(({ row }) => row));
        };
        return;
      }
      document.getElementById("mock-toggle").onclick = () => {
        if (mock.started !== null) pauseMock();
        else {
          const minutes = document.getElementById("mock-minutes");
          if (!mock.begun && (!minutes.value || !minutes.reportValidity())) return;
          if (!mock.begun) mock.limit = minutes.valueAsNumber * 60000;
          mock.begun = true;
          mock.started = performance.now();
        }
        renderPage();
      };
      document.getElementById("mock-submit").onclick = () => finishMock(paper);
      if (mock.started !== null) mockTimer = setInterval(() => {
        const remaining = mock.limit - mockElapsed();
        if (remaining <= 0) finishMock(paper);
        else document.getElementById("mock-remaining").textContent = "剩余 " + elapsedLabel(remaining);
      }, 250);
    }

    function rootExamLabel() { return window.ExamRoom.read() ? "继续全真模考" : "全真模考"; }

    function paperProgress(p, attemptsByPaper, completedByPaper) {
      const total = p.reading_only ? 0 : (p.count ?? ((p.questions?.length || 0) + (p.tasks?.length || 0)));
      const done = (attemptsByPaper.get(p.paper_key)?.size || 0) + (completedByPaper.get(p.paper_key)?.size || 0);
      const pct = total > 0 ? Math.min(100, Math.round((done * 100) / total)) : 0;
      const status = done === 0 ? "todo" : (total > 0 && done >= total ? "done" : "doing");
      const year = (p.year && String(p.year)) || (String(p.title || p.paper_key || "").match(/\b(20\d{2})\b/)?.[1]) || "";
      const examLabel = { cet4: "四级", cet6: "六级", kaoyan: "考研" }[p.exam] || "自建";
      const badges = [];
      if (p.reading_only) badges.push("精读短文");
      else if (Array.isArray(p.sections) && p.sections.length) {
        const types = new Set(p.sections.map((s) => s.type));
        if (types.has("listening")) badges.push("听力");
        if (types.has("cloze") || types.has("matching") || types.has("reading")) badges.push("阅读");
        if (types.has("writing") || types.has("translation") || p.sections.some((s) => s.tasks?.length)) badges.push("写译");
      } else {
        if (p.listening_file || p.audio_url) badges.push("听力");
        if (p.questions?.length || p.count) badges.push("阅读");
        if (p.tasks?.length) badges.push("写译");
      }
      return { total, done, pct, status, year, examLabel, badges };
    }

    function libraryMarkup(papers, activeKey) {
      const attemptsByPaper = new Map();
      for (const row of state.webRecords.attempts || []) {
        if (!row.chosen || !row.paper_key) continue;
        if (!attemptsByPaper.has(row.paper_key)) attemptsByPaper.set(row.paper_key, new Set());
        attemptsByPaper.get(row.paper_key).add(row.uid);
      }
      const completedByPaper = new Map();
      for (const row of state.webRecords.compositions || []) {
        if (!row.completed_at || !row.paper_key) continue;
        if (!completedByPaper.has(row.paper_key)) completedByPaper.set(row.paper_key, new Set());
        completedByPaper.get(row.paper_key).add(row.uid);
      }
      const enriched = papers.map((p) => ({ paper: p, meta: paperProgress(p, attemptsByPaper, completedByPaper) }));
      const years = [...new Set(enriched.map((item) => item.meta.year).filter(Boolean))].sort((a, b) => b.localeCompare(a));
      const q = libQuery.trim().toLowerCase();
      const exam = libExam || state.exam || "all";
      const filtered = enriched.filter(({ paper: p, meta }) => {
        if (exam !== "all" && p.exam !== exam) return false;
        if (libYear && meta.year !== libYear) return false;
        if (libStatus !== "all" && meta.status !== libStatus) return false;
        if (libSource === "offline" && (p.online || p.custom)) return false;
        if (libSource === "online" && !p.online) return false;
        if (libSource === "custom" && !p.custom && !p.reading_only) return false;
        if (q && !`${p.title || ""} ${p.paper_key || ""} ${meta.year} ${meta.examLabel}`.toLowerCase().includes(q)) return false;
        return true;
      });
      const groups = new Map();
      for (const item of filtered) {
        const year = item.meta.year || "其他";
        if (!groups.has(year)) groups.set(year, []);
        groups.get(year).push(item);
      }
      const completedCount = enriched.filter((item) => item.meta.status === "done").length;
      const examPills = [["all", "全部考试"], ["cet4", "四级"], ["cet6", "六级"], ["kaoyan", "考研"]];
      const statusPills = [["all", "全部状态"], ["todo", "未开始"], ["doing", "进行中"], ["done", "已完成"]];
      const sourcePills = [["all", "全部来源"], ["offline", "已离线"], ["online", "按需加载"], ["custom", "自建与短文"]];
      return `
        <section id="workbench-library" class="workbench-library" aria-label="真题文库">
          <div class="card workbench-library-bar">
            <div class="row space-between workbench-library-top">
              <input id="wb-lib-search" type="search" class="input-control wb-lib-search"
                aria-label="搜索真题试卷" placeholder="搜索年份、套次或试卷标题…" value="${escapeHtml(libQuery)}" />
              <button type="button" class="btn-quiet" id="wb-filters-toggle" aria-expanded="${filtersOpen}" aria-controls="wb-filters">${examPills.find(([id]) => id === exam)?.[1] || "筛选"}${libYear || libSource !== "all" ? " · 筛选" : ""} ${filtersOpen ? "▴" : "▾"}</button>
            </div>
            <div class="row wb-lib-pills" role="group" aria-label="按进度筛选">
              ${statusPills.map(([id, label]) =>
                `<button type="button" class="plugin-pill${libStatus === id ? " active" : ""}" data-lib-status="${id}" aria-pressed="${libStatus === id}">${label}</button>`).join("")}
              <span class="muted wb-lib-summary" role="status">${filtered.length} / ${papers.length} 套 · 已完成 ${completedCount} 套</span>
            </div>
            <div id="wb-filters" ${filtersOpen ? "" : "hidden"}>
              <select id="wb-lib-year" class="select-control" aria-label="按年份筛选">
                <option value="">全部年份</option>
                ${years.map((y) => `<option value="${escapeHtml(y)}" ${libYear === y ? "selected" : ""}>${escapeHtml(y)} 年</option>`).join("")}
              </select>
              <div class="row wb-lib-pills" role="group" aria-label="按考试筛选">
                ${examPills.map(([id, label]) =>
                  `<button type="button" class="plugin-pill${exam === id ? " active" : ""}" data-lib-exam="${id}" aria-pressed="${exam === id}">${label}</button>`).join("")}
              </div>
              <div class="row wb-lib-pills" role="group" aria-label="按来源筛选">
                ${sourcePills.map(([id, label]) =>
                  `<button type="button" class="plugin-pill${libSource === id ? " active" : ""}" data-lib-source="${id}" aria-pressed="${libSource === id}">${label}</button>`).join("")}
              </div>
            </div>
          </div>
          ${filtered.length ? [...groups].map(([year, group]) =>
            `<details class="library-year" data-year="${escapeHtml(year)}" ${!q && !libYear && foldedYears.has(year) ? "" : "open"}>
              <summary>${escapeHtml(year)}${year === "其他" ? "" : " 年"} · ${group.length} 套</summary>
              <div class="paper-library-grid">
            ${group.map(({ paper: p, meta }) => {
              const isCurrent = p.paper_key === activeKey;
              const stateBadge = p.reading_only ? "个人短文" : p.custom ? "自建试卷" : p.online ? "在线按需" : "已离线";
              const statusText = p.reading_only ? `${p.words || 0} 词 · 约 ${p.minutes || 1} 分钟`
                : meta.total && !meta.done ? `共 ${meta.total} 题`
                : meta.total > 0 ? `进度 ${meta.done} / ${meta.total} 题 (${meta.pct}%)` : "自由研习";
              return `<article class="card paper-lib-card${isCurrent ? " is-current" : ""}">
                <div class="row space-between paper-lib-head">
                  <div class="row paper-lib-badges">
                    <span class="plugin-badge">${escapeHtml(meta.examLabel)}</span>
                    ${meta.year ? `<span class="plugin-tag">${escapeHtml(meta.year)}</span>` : ""}
                    <span class="plugin-status${!p.online ? " is-on" : ""}">${stateBadge}</span>
                  </div>
                  ${isCurrent ? '<span class="vocab-badge badge-active">当前</span>' : ""}
                </div>
                <h3 class="paper-lib-title">${escapeHtml(p.title)}</h3>
                <div class="row paper-lib-sections">
                  ${meta.badges.map((b) => `<span class="plugin-tag">${escapeHtml(b)}</span>`).join("")}
                  <span class="muted paper-lib-stat">${escapeHtml(statusText)}</span>
                </div>
                ${meta.done > 0 && meta.total > 0 ? `<div class="paper-lib-bar" aria-hidden="true"><span style="width:${meta.pct}%"></span></div>` : ""}
                <div class="row paper-lib-actions">
                  <button type="button" class="${isCurrent || meta.status === "doing" ? "btn-primary" : "btn-secondary"}" data-lib-open="${escapeHtml(p.paper_key)}">${meta.done > 0 ? "继续练习" : "开始练习"}</button>
                  ${p.reading_only ? "" : `<button type="button" class="btn-quiet" data-lib-exam-start="${escapeHtml(p.paper_key)}">全真模考</button>`}
                </div>
              </article>`;
            }).join("")}
              </div>
            </details>`).join("") : `<div class="card"><p class="muted">没有符合当前筛选条件的试卷。可清空搜索词或切换筛选条件。</p></div>`}
        </section>`;
    }

    function renderLibrary(root, papers) {
      delete document.body.dataset.mobileFocus;
      pauseMock();
      collectorSpeech.stop();
      listeningPanel?.pause();
      root.innerHTML = `<header class="page-header library-header">
        <div class="row"><button type="button" id="library-back" class="btn-quiet" aria-label="返回">←</button><h1 class="page-title">真题文库</h1></div>
        <button id="workbench-view-practice" type="button" class="btn-secondary">当前作答 →</button>
      </header>${libraryMarkup(papers, state.activePaperKey)}`;
      for (const group of root.querySelectorAll(".library-year")) {
        group.ontoggle = () => {
          if (!group.isConnected || libQuery.trim() || libYear) return;
          if (group.open) foldedYears.delete(group.dataset.year);
          else foldedYears.add(group.dataset.year);
        };
      }
      root.querySelector("#library-back").onclick = () => back();
      root.querySelector("#workbench-view-practice").onclick = () => {
        libraryY = window.scrollY;
        libraryOpen = false;
        routeChanged();
        renderPage();
        window.scrollTo(0, 0);
      };
      const toggle = root.querySelector("#wb-filters-toggle");
      toggle.onclick = () => {
        filtersOpen = !filtersOpen;
        renderPage();
        root.querySelector("#wb-filters-toggle").focus({ preventScroll: true });
      };
      const libSearch = root.querySelector("#wb-lib-search");
      if (libSearch) libSearch.oninput = () => {
        libQuery = libSearch.value;
        const pos = libSearch.selectionStart;
        renderPage();
        const next = root.querySelector("#wb-lib-search");
        if (next) { next.focus({ preventScroll: true }); try { next.setSelectionRange(pos, pos); } catch {} }
      };
      const libYearSelect = root.querySelector("#wb-lib-year");
      if (libYearSelect) libYearSelect.onchange = () => { libYear = libYearSelect.value; renderPage(); };
      for (const btn of root.querySelectorAll("[data-lib-exam]")) btn.onclick = () => { libExam = btn.dataset.libExam; renderPage(); };
      for (const btn of root.querySelectorAll("[data-lib-status]")) btn.onclick = () => { libStatus = btn.dataset.libStatus; renderPage(); };
      for (const btn of root.querySelectorAll("[data-lib-source]")) btn.onclick = () => { libSource = btn.dataset.libSource; renderPage(); };
      for (const btn of root.querySelectorAll("[data-lib-open]")) btn.onclick = () => {
        libraryY = window.scrollY;
        if (!libExam) libExam = state.exam || "all";
        libraryOpen = false;
        openPaperCommand(paperByKey(btn.dataset.libOpen));
        window.scrollTo(0, 0);
      };
      for (const btn of root.querySelectorAll("[data-lib-exam-start]")) btn.onclick = () => {
        fullExam(paperByKey(btn.dataset.libExamStart));
      };
    }

    function renderWorkbench(root) {
      detachHeader?.();
      detachHeader = null;
      saveDesk?.();
      saveDesk = reader = null;
      disposeCollector?.();
      disposeCollector = null;
      const papers = allPapers();
      if (libraryOpen) return renderLibrary(root, papers);
      const paper = paperByKey(state.activePaperKey);
      if (mock && mock.key !== paper.paper_key) { pauseMock(); mock = null; }
      document.body.dataset.mobileFocus = "true";
      const noteObj = state.webRecords.notes.find((n) => n.uid === paper.paper_key);
      const latestAnswers = new Map((mock ? mock.report?.details || [] : state.webRecords.attempts)
        .map((row) => [mock ? row.row.uid : row.uid, row]));
      const bookmarks = new Set(state.webRecords.bookmarks.map((row) => row.uid));
      const parts = practiceSections(paper);
      const segmented = parts.length > 0;
      const lastSection = positions.get(paper.paper_key);
      const selected = parts.find((part) => part.id === lastSection) || parts[0];
      sectionId = selected?.id || "";
      const overview = segmented && (expandedPaper === paper.paper_key || printOverview);
      const shown = segmented ? (overview ? parts : [selected]) : [];
      const subject = !overview && selected?.tasks.length ? selected : null;
      const view = JSON.stringify([paper.paper_key, overview ? "all" : selected?.id || "", workshopOpen]);
      const scrollKey = (node) => node.dataset.passageScroll || "questions:" + node.dataset.questionScroll;
      const panes = "[data-passage-scroll], [data-question-scroll]";
      const saved = deskPositions.get(view) || {};
      deskPositions.set(view, saved);
      const scrollPositions = saved.scroll || new Map();
      const reading = paper.reading_only === true;
      const showingWorkshop = !reading && (segmented ? Boolean(subject) : (workshopOpen || !paper.questions.length));
      const chosenFor = (q) => mock && !mock.report ? mock.answers[q.uid] : latestAnswers.get(q.uid)?.chosen;
      const completedTasks = new Set(state.webRecords.compositions
        .filter((row) => row.paper_key === paper.paper_key && row.completed_at).map((row) => row.uid));
      const selectedIndex = parts.indexOf(selected);
      const livePart = shown.find((part) => part.type === "listening");
      const canAnswer = !mock || (mock.started !== null && !mock.report);
      const banks = new Map();

      function buildBank(part) {
        const first = part.questions[0];
        const exclusive = part.type === "cloze" && first?.qtype === "blank" && optionLayout(first) === "chips";
        const matching = part.type === "matching" && first?.qtype === "match" && optionLayout(first) === "letters";
        if ((!exclusive && !matching) || !part.questions.every((q) => q.options.join("\n") === first.options.join("\n"))) return "";
        const key = paper.paper_key + ":" + part.id;
        const current = part.questions.find((q) => q.uid === focusedQuestions.get(key))
          || part.questions.find((q) => !chosenFor(q)) || first;
        const used = new Map();
        for (const q of part.questions) {
          const choice = chosenFor(q);
          if (choice) used.set(choice, [...(used.get(choice) || []), q]);
        }
        banks.set(part.id, { key, current, used, exclusive });
        const firstLetter = first.options[0][0], lastLetter = first.options.at(-1)[0];
        return `<fieldset class="shared-bank"><legend>${matching ? "本篇段落索引" : "本篇共享词库"} ${firstLetter}–${lastLetter}</legend>
          <label>当前空 <select class="select-control" data-bank-target="${escapeHtml(part.id)}">${part.questions.map((q) =>
            `<option value="${escapeHtml(q.uid)}" ${q.uid === current.uid ? "selected" : ""}>第 ${q.q_no} 题</option>`).join("")}</select></label>
          <div class="option-grid option-grid-chips">${first.options.map((option) => {
            const letter = option[0], others = (used.get(letter) || []).filter((row) => row.uid !== current.uid);
            const numbers = (used.get(letter) || []).map((row) => row.q_no).join("、");
            return `<button type="button" class="option-btn${numbers ? " bank-used" : ""}${letter === chosenFor(current) ? " selected" : ""}"
              data-bank-option="${escapeHtml(part.id)}" data-letter="${escapeHtml(letter)}" ${canAnswer && (!exclusive || !others.length) ? "" : "disabled"}>
              ${escapeHtml(matching ? letter : option)}${numbers ? `<span class="bank-use"> · ${numbers}</span>` : ""}</button>`;
          }).join("")}</div></fieldset>`;
      }

      function questionMarkup(q, part) {
        const latest = latestAnswers.get(q.uid);
        const chosen = chosenFor(q);
        const bookmarked = bookmarks.has(q.uid);
        const layout = optionLayout(q);
        const bank = banks.get(part?.id);
        const feedback = !latest ? "" : chosen === q.answer ? `答对了 · ${chosen}` : `${chosen ? "选 " + chosen : "未答"} · 正确 ${q.answer}`;
        return `<article class="question-box" tabindex="-1" id="paper-question-${q.q_no}" data-uid="${escapeHtml(q.uid)}"
          ${feedback ? `data-feedback="${escapeHtml(feedback)}"` : ""}
          data-section-id="${escapeHtml(part?.id)}">
          <div class="question-stem">
            ${bank ? `<button type="button" class="btn-quiet question-number" data-focus-question="${escapeHtml(q.uid)}"
              aria-pressed="${bank.current.uid === q.uid}">第 ${q.q_no} 题</button>` : `第 ${q.q_no} 题 · `}
            <span data-word-source>${escapeHtml(q.stem)}</span>
          </div>
          <div class="option-grid option-grid-${layout}" ${layout === "letters" ? `style="--letter-count:${q.options.length}"` : ""}>${q.options.map((opt) => {
            const letter = opt.trim()[0];
            let cls = "option-btn";
            if (latest && letter === q.answer) cls += " correct";
            else if (latest && letter === chosen) cls += " wrong";
            else if (letter === chosen) cls += " selected";
            const reserved = bank?.exclusive && bank.used.get(letter)?.some((row) => row.uid !== q.uid);
            if (reserved) cls += " bank-used";
            return `<button class="${cls}" data-uid="${escapeHtml(q.uid)}" data-letter="${escapeHtml(letter)}" aria-pressed="${letter === chosen}"
              ${!canAnswer || reserved ? "disabled" : ""} ${layout === "letters" ? `aria-label="段落 ${escapeHtml(letter)}"` : ""}>
              ${escapeHtml(layout === "letters" ? letter : opt)}</button>`;
          }).join("")}</div>
          <div class="row space-between question-tools">
            <div class="row">
              <button class="btn-quiet bookmark-btn" data-uid="${escapeHtml(q.uid)}">${bookmarked ? "★ 已收藏" : "☆ 收藏本题"}</button>
              ${mock && !mock.report ? "" : questionAiButtons(escapeHtml(q.uid))}
            </div>
            ${latest ? `<span class="mono muted">已作答：${escapeHtml(chosen || "未答")} / 答案 ${escapeHtml(q.answer)}</span>` : ""}
          </div>
          ${latest && q.explanation ? `<div class="explain-box">${escapeHtml(q.explanation)}</div>` : ""}
          ${mock && !mock.report ? "" : `<div class="print-only">答案 ${escapeHtml(q.answer)} · ${escapeHtml(q.explanation)}</div>`}
        </article>`;
      }

      function structureToggle(questions) {
        if ((mock && !mock.report) || !reviewAllowed() || (!reading &&
            (!questions.length || !questions.every(q => latestAnswers.has(q.uid))))) return "";
        const submitted = reading || mock?.report || paper.questions.every(q => latestAnswers.has(q.uid));
        return '<label class="structure-toggle"><input type="checkbox" data-reading-structure> 句子结构' +
          '<small> · 从句下划线，逻辑词加粗，插入语及分号用斜体</small></label>' +
          (submitted ? '<label class="structure-toggle"><input type="checkbox" data-collocations> 熟词僻义 / 搭配 ' +
            '<small role="status"></small></label>' : "");
      }

      function sectionMarkup(part) {
        if (part.tasks.length) return `<section class="workbench-section workbench-subjective">
          ${overview ? writing.overview(paper, part.tasks, part.title) : '<div id="workshop"></div>'}</section>`;
        const mainPassage = part.passages.length > 0;
        const key = escapeHtml(part.id);
        const passageId = overview ? "part-passage-" + key : "passage-area";
        const bank = buildBank(part);
        const materials = part.passages.map(([start, end, images, bankStart], index) => {
          const hasBankMarks = bank && bankStart && state.webRecords.highlights.some((row) => row.paper_key === paper.paper_key &&
            !row.deleted && row.target === "passage" && row.end > bankStart && row.start < end);
          return `<div ${index ? "" : `id="${passageId}"`} class="passage-body" tabindex="-1" data-word-source
            data-source-uid="${escapeHtml(part.questions[0]?.uid)}" data-highlight-target="passage"
            data-highlight-start="${start}" data-highlight-end="${bank && bankStart && !hasBankMarks ? bankStart : end}"></div>
            ${window.VerbaWebContent.imagesMarkup(images, escapeHtml)}`;
        }).join("");
        return `<section class="workbench-section" aria-label="${escapeHtml(part.title)}">
          ${overview ? `<h2 class="card-title">${escapeHtml(part.title)}</h2>` : ""}
          ${part.type === "listening" ? `<div id="workbench-listening" class="workbench-listening-shelf" hidden></div>
            ${paper.transcript ? '<details class="card listening-transcript"><summary>听力原文</summary><div data-word-source data-highlight-target="transcript" class="passage-body"></div></details>' : ""}` : ""}
          <div class="workbench-grid${!mainPassage ? " workbench-one-column" : overview ? "" : " workbench-paired"}">
            ${mainPassage ? `<aside class="card workbench-passage-card" data-passage-section="${key}" aria-label="本篇原文">
              <h2 class="card-title">原文精读</h2>
              ${part.type === "listening" ? "" : structureToggle(part.questions)}
              <div class="workbench-passage-text" data-passage-scroll="${key}" tabindex="0" aria-label="原文内容">${materials}</div>
              ${bank}</aside>` : ""}
            <div class="workbench-questions" ${mainPassage && !overview ? `data-question-scroll="${key}" tabindex="0" aria-label="本篇小题"` : ""}>
              ${part.questions.map((q) => questionMarkup(q, part)).join("")}</div>
          </div>
        </section>`;
      }

      const answeredCount = paper.questions.filter(chosenFor).length;
      const totalObjective = paper.questions.length;
      const activeSheetQuestions = segmented ? (overview ? paper.questions : (selected?.questions || [])) : paper.questions;

      root.innerHTML = `
        <div class="page-header workbench-header${segmented ? " segmented-header" : ""}">
          <div>
            <h1 class="page-title">研习案台</h1>
            <p class="page-sub">${reading ? `${paper.words} 词 · 约 ${paper.minutes} 分钟 · 仅存本机` :
              totalObjective ? `已答 ${answeredCount} / ${totalObjective} 题` : escapeHtml(paper.title)}</p>
          </div>
          <div class="row workbench-header-actions">
            <button id="workbench-view-library" type="button" class="btn-quiet">真题文库</button>
            ${reading ? '<button id="export-reader-btn" class="btn-secondary">导出短文 JSON</button>' :
              `<button id="full-exam" class="btn-primary">${rootExamLabel()}</button>`}
            <button class="btn-secondary" type="button" data-zen-toggle>沉浸书斋</button>
          </div>
        </div>
        <div class="workbench-subbar row space-between">
          <div class="row workbench-subbar-left">
            <select id="paper-picker" class="select-control" aria-label="研习试卷">
              ${papers
                .map(p => `<option value="${escapeHtml(p.paper_key)}" ${p.paper_key === paper.paper_key ? "selected" : ""}>${escapeHtml(p.title)}</option>`)
                .join("")}
            </select>
            ${experience.readingPicker(readingScale(), "workbench-reading-scale")}
            ${!segmented && paper.tasks?.length ? `<button id="workshop-toggle" class="btn-secondary" aria-pressed="${workshopOpen || !paper.questions.length}">写作 / 翻译</button>` : ""}
          </div>
          <details class="wb-tools">
            <summary aria-label="更多工具"><span class="tools-prefix">更多</span>工具</summary>
            <div class="row workbench-subbar-tools">
            <button id="ask-paper-ai" class="btn-quiet">按本卷问 AI</button>
            <button id="grab-selection-btn" class="btn-quiet">划词入本</button>
            <button id="import-reader-btn" class="btn-quiet">快速导入英文短文</button>
            <button id="import-paper-btn" class="btn-quiet">导入试卷 JSON</button>
            <button id="build-paper-btn" class="btn-quiet">制作试卷</button>
            <input id="import-paper-input" type="file" accept=".json,application/json" hidden />
            ${paper.custom ? '<button id="delete-paper-btn" class="btn-quiet">删除本卷</button>' : ""}
            </div>
          </details>
        </div>

        ${!segmented ? `<div id="workshop" ${paper.tasks?.length && showingWorkshop ? "" : "hidden"}></div>` : ""}
        <div id="objective-workbench" ${!segmented && showingWorkshop ? "hidden" : ""}>
        ${segmented ? `<div class="paper-section-nav">
          <nav class="row paper-section-tabs" aria-label="试卷大题">${parts.map((part) => {
            const done = part.questions.filter(chosenFor).length + part.tasks.filter((q) => completedTasks.has(q.uid)).length;
            const total = part.questions.length + part.tasks.length;
            return `<button type="button" class="btn-secondary" data-paper-section="${escapeHtml(part.id)}" aria-pressed="${!overview && part === selected}">
              ${escapeHtml(part.title)} <span class="section-progress">${done === total ? `<span aria-label="已完成">✓</span>` : `${done}/${total}`}</span></button>`;
          }).join("")}</nav>
          <div class="row paper-section-meta">
            ${activeSheetQuestions.length ? `<details class="workbench-sheet-popover">
              <summary>答题卡 (${activeSheetQuestions.filter(chosenFor).length}/${activeSheetQuestions.length})</summary>
              <div class="workbench-sheet-grid" role="list" aria-label="快速跳题">
                ${activeSheetQuestions.map((q) => {
                  const latest = latestAnswers.get(q.uid);
                  const chosen = chosenFor(q);
                  const stateCls = latest ? (chosen === q.answer ? " is-right" : " is-wrong") : chosen ? " is-picked" : "";
                  return `<button type="button" class="sheet-q-btn${stateCls}" data-sheet-jump="${escapeHtml(q.uid)}">${q.q_no}</button>`;
                }).join("")}
              </div>
            </details>` : ""}
            <button type="button" class="btn-quiet" data-paper-overview aria-pressed="${overview}">${overview ? "返回分题" : "展开整卷"}</button>
          </div>
        </div>` : ""}
        <div class="row workbench-mode" role="group" aria-label="研习模式" ${reading || (showingWorkshop && !mock) ? "hidden" : ""}>
          <button id="free-study" class="btn-secondary" aria-pressed="${!mock}">自由研习</button>
          <button id="timed-study" class="btn-secondary" aria-pressed="${Boolean(mock)}">模拟计时</button>
        </div>
        ${mockMarkup()}
        <form id="workbench-collector" class="selection-card" aria-label="收入生词本" hidden>
          <div class="row"><strong></strong><span data-phones></span></div>
          <div class="row" data-collect-word><input class="input-control" aria-label="中文释义" maxlength="3000" placeholder="中文释义（可选）">
            <button class="btn-secondary" type="button" data-preview-word>朗读试听</button>
            <button class="btn-primary" type="submit">收入生词本</button></div>
          <div class="row" data-highlight-tools aria-label="荧光标注">
            <button type="button" class="btn-quiet" data-mark-color="yellow" aria-label="荧光标注 · 黄色">黄</button>
            <button type="button" class="btn-quiet" data-mark-color="green" aria-label="荧光标注 · 绿色">绿</button>
            <button type="button" class="btn-quiet" data-mark-color="blue" aria-label="荧光标注 · 蓝色">蓝</button>
            <button type="button" class="btn-secondary" data-highlight-note>附带札记</button>
          </div>
        </form>
        ${segmented ? shown.map(sectionMarkup).join("") : `<details id="workbench-listening" class="optional-listening" hidden><summary>听力精听与听写</summary></details>
        <div class="workbench-grid${reading ? " workbench-one-column reader-study" : paper.questions.length && paper.passage ? " workbench-paired" : ""}">
          <div class="card workbench-passage-card" data-passage-scroll="legacy">
            <h2 class="card-title">原文精读</h2>
            ${structureToggle(paper.questions)}
            <div id="passage-area" class="passage-body" data-word-source data-highlight-target="passage"></div>
            ${reading && paper.translation ? `<details class="reading-translation"><summary>参考译文</summary>
              <div class="passage-body">${escapeHtml(paper.translation)}</div></details>` : ""}
            ${window.VerbaWebContent.imagesMarkup(paper.images, escapeHtml)}
            ${paper.transcript ? '<details><summary>听力原文</summary><div data-word-source data-highlight-target="transcript" class="passage-body"></div></details>' : ""}
          </div><div class="workbench-questions">${paper.questions.map((q) => questionMarkup(q)).join("")}</div>
        </div>
`}
        ${segmented && !overview ? `<nav class="row space-between section-pager" aria-label="大题翻页">
          <button class="btn-secondary" type="button" data-section-step="-1" ${selectedIndex === 0 ? "disabled" : ""}>← 上一大题</button>
          <button class="btn-secondary" type="button" data-section-step="1" ${selectedIndex === parts.length - 1 ? "disabled" : ""}>下一大题 →</button>
        </nav>` : ""}
        <div class="card workbench-notes">
            ${noteObj?.note ? `<div class="print-only print-note">随篇札记
  ${escapeHtml(noteObj.note)}</div>` : ""}
            <label class="nav-group-label" for="paper-note">随篇札记</label>
            <textarea id="paper-note" class="textarea-control" placeholder="记录句式拆解或生词搭配…">${escapeHtml(
              noteDrafts.get(paper.paper_key) ?? noteObj?.note ?? ""
            )}</textarea>
            <div class="row" style="margin-top:8px;">
              <button id="save-note-btn" class="btn-secondary">保存札记</button>
            </div>
            <section class="highlight-summary" aria-labelledby="highlight-summary-title">
              <div class="row space-between"><h3 id="highlight-summary-title" class="card-title">本卷标注与札记</h3>
                <button type="button" class="btn-secondary" id="export-highlights">导出精读笔记</button></div>
              <ul id="highlight-list"></ul>
            </section>
            <dialog class="quick-dialog" id="highlight-editor" aria-labelledby="highlight-title">
              <form class="highlight-editor-form">
                <div class="row space-between"><h2 id="highlight-title" class="card-title">荧光标注与札记</h2>
                  <button type="button" class="btn-quiet" data-highlight-close>关闭</button></div>
                <blockquote></blockquote>
                <label for="highlight-color">颜色</label>
                <select id="highlight-color" class="select-control"><option value="yellow">黄</option><option value="green">绿</option><option value="blue">蓝</option></select>
                <label for="highlight-note">随堂札记</label>
                <textarea id="highlight-note" class="textarea-control" maxlength="4000" rows="4"></textarea>
                <div class="row"><button class="btn-primary" type="submit">保存标注</button>
                  <button class="btn-quiet" type="button" data-highlight-remove>删除标注</button></div>
              </form>
            </dialog>
        </div>
        </div>
      `;

      if (segmented) {
        const tabs = root.querySelector(".paper-section-tabs");
        const active = tabs.querySelector('[aria-pressed="true"]');
        const subbar = root.querySelector(".workbench-subbar");
        const tools = subbar.querySelector(".workbench-subbar-tools");
        const title = root.querySelector(".workbench-header");
        const meta = root.querySelector(".paper-section-meta");
        const library = root.querySelector("#workbench-view-library");
        const picker = root.querySelector("#paper-picker");
        const paired = root.querySelector(".workbench-paired");
        const actions = [...title.querySelectorAll("button:not(#workbench-view-library)"),
          ...subbar.querySelectorAll(".workbench-subbar-left > :not(#paper-picker)"), meta.querySelector("[data-paper-overview]")];
        if (paired && !mock) actions.push(root.querySelector(".workbench-mode"));
        // Keep the same elements and listeners when a tablet rotates.
        const anchors = [library, ...actions].map(el => {
          const anchor = document.createComment("desktop");
          el.before(anchor);
          return anchor;
        });
        const query = matchMedia("(max-width: 920px)");
        const updateBar = paired && active && !mock && selected.type !== "listening"
          ? bindReadingBar({ subbar, paired, meta, active, selected, query, saved })
          : null;
        function compact() {
          if (query.matches) {
            subbar.prepend(library);
            tools.prepend(...actions);
            library.textContent = "‹ 文库";
            picker.title = paper.title;
            picker.selectedOptions[0].textContent = paper.title.replace(
              /^(\d{4}) 年 (\d+) 月([四六]级) · 第 (\d+) 套$/, "$1.$2 $3·$4");
          } else {
            [library, ...actions].forEach((el, index) => anchors[index].after(el));
            library.textContent = "真题文库";
            picker.selectedOptions[0].textContent = paper.title;
          }
          updateBar?.(picker.selectedOptions[0].textContent);
          centerSection(tabs, active);
        }
        compact();
        query.addEventListener("change", compact);
        const cleanup = () => query.removeEventListener("change", compact);
        detachHeader = cleanup;
      }
      root.querySelector("#workbench-view-library").onclick = () => {
        if (back("library")) return;
        libraryOpen = true;
        routeChanged();
        renderPage();
        window.scrollTo({ top: libraryY, behavior: "instant" });
      };
      const input = document.getElementById("import-paper-input");
      document.getElementById("import-paper-btn").onclick = () => input.click();
      const saveCustomPaper = (imported) => {
        if (state.customPapers.some((entry) => entry.id === imported.id)) throw new Error("id：本机已有此试卷。");
        const prior = state.activePaperKey;
        state.customPapers.push(imported);
        state.activePaperKey = imported.paper_key;
        try { saveState(); } catch (error) {
          state.customPapers.pop();
          state.activePaperKey = prior;
          throw error;
        }
        workshopOpen = false;
        libraryOpen = false;
        if (state.page === "workbench") renderPage();
        showToast(imported.reading_only ? "已保存精读短文" : "已保存试卷 · " + (imported.questions.length + (imported.tasks?.length || 0)) + " 道题");
      };
      const importReader = document.getElementById("import-reader-btn");
      importReader.onclick = () => window.VerbaPaperBuilder.openReader(importReader, saveCustomPaper, paper.exam);
      const builder = document.getElementById("build-paper-btn");
      builder.onclick = () => window.VerbaPaperBuilder.openBuilder(builder, saveCustomPaper, paper.exam);
      input.onchange = async () => {
        const file = input.files[0];
        input.value = "";
        if (!file) return;
        try {
          if (file.size > 4 * 1024 * 1024) throw new Error("试卷文件超过 4 MiB。");
          let raw;
          try { raw = JSON.parse((await file.text()).replace(/^\uFEFF/, "")); }
          catch { throw new Error("文件不是有效的 JSON。"); }
          saveCustomPaper(tools.normalizePaper(raw));
        } catch (error) { showToast("导入失败 · " + error.message); }
      };
      const deletePaper = document.getElementById("delete-paper-btn");
      if (deletePaper) deletePaper.onclick = async () => {
        if (!await experience.ask({ title: "删除本卷", message: "删除本机试卷「" + paper.title + "」？已保存的学习记录会保留。", trigger: deletePaper })) return;
        state.customPapers = state.customPapers.filter((entry) => entry.id !== paper.id);
        state.activePaperKey = allPapersForExam()[0].paper_key;
        saveState();
        renderPage();
      };
      if (!reading) document.getElementById("full-exam").onclick = () => fullExam(paper);
      else document.getElementById("export-reader-btn").onclick = () => tools.download(
        JSON.stringify(window.VerbaPaperBuilder.paperDocument(paper), null, 2), paper.id + ".json", "application/json");
      document.getElementById("paper-picker").onchange = (event) => {
        libraryOpen = false;
        openPaperCommand(paperByKey(event.target.value));
      };
      document.getElementById("ask-paper-ai").onclick = () => {
        openAssistant("sentence", paper.paper_key, `请针对试卷《${paper.title}》精讲原文主旨与长难句脉络：\n\n${paper.passage}`);
      };

      for (const btn of root.querySelectorAll("[data-sheet-jump]")) btn.onclick = () => {
        const popover = btn.closest("details");
        if (popover) popover.open = false;
        navigateQuestion(btn.dataset.sheetJump);
      };

      const workshop = root.querySelector("#workshop");
      const toggleWorkshop = root.querySelector("#workshop-toggle");
      if (toggleWorkshop) {
        toggleWorkshop.disabled = !paper.questions.length || Boolean(mock && !mock.report && mock.begun);
        toggleWorkshop.onclick = () => {
          workshopOpen = !workshopOpen;
          if (workshopOpen) listeningPanel?.pause();
          routeChanged();
          renderPage();
        };
        if (!workshop.hidden) writing.render(workshop, paper);
      }
      if (subject) writing.render(workshop, { ...paper, tasks: subject.tasks });
      for (const button of root.querySelectorAll("[data-paper-section]")) {
        button.onclick = () => revealSection(paper, button.dataset.paperSection);
      }
      for (const button of root.querySelectorAll("[data-overview-task]")) {
        button.onclick = () => navigateQuestion(button.dataset.overviewTask);
      }
      for (const button of root.querySelectorAll("[data-section-step]")) {
        button.onclick = () => revealSection(paper, parts[selectedIndex + Number(button.dataset.sectionStep)].id);
      }
      const overviewButton = root.querySelector("[data-paper-overview]");
      if (overviewButton) overviewButton.onclick = () => revealSection(paper, overview ? selected.id : "all");
      if (listeningPanel?.key !== paper.paper_key) {
        listeningPanel?.dispose();
        listeningPanel = null;
      }
      if (!segmented || livePart) {
        listeningPanel ||= paper.listening_file || paper.audio_url || paper.transcript
          ? window.VerbaListening.createListeningPanel(paper, escapeHtml, (term, sentence) => {
            window.VerbaVocabPage.addWords(state.snapshot.vocabulary, [{ term, contexts: [{
              paper_key: paper.paper_key, uid: paper.paper_key + "::dictation", title: paper.title, sentence, section: "listening",
            }] }]);
            saveState();
            showToast("已收入生词本");
          }, seconds => {
            if (!mock) experience.rememberPosition?.(paper.exam, {kind:"listening", key:paper.paper_key, seconds});
          }) : null;
      }
      const shelf = document.getElementById("workbench-listening");
      if (listeningPanel && shelf) {
        shelf.hidden = false;
        shelf.appendChild(listeningPanel.panel);
        if (shelf.matches("details")) {
          shelf.open = listeningPanel.expanded ?? Boolean(paper.listening_file || paper.audio_url);
          const player = listeningPanel;
          shelf.ontoggle = () => {
            player.expanded = shelf.open;
            if (!shelf.open) player.pause();
          };
        }
      } else listeningPanel?.pause();

      disposeCollector = window.VerbaWordCollector.bind(root, paper, {
        state, tools, collectorSpeech, skills, study, saveState, showToast, sync: window.VerbaSync, mergeSavedProgress,
        openHighlight: locateHighlight, reviewAllowed,
      });
      for (const pane of root.querySelectorAll(panes)) {
        pane.scrollTop = scrollPositions.get(scrollKey(pane)) || 0;
      }
      const grid = root.querySelector(".workbench-paired");
      const trackQuestion = uid => rememberQuestion(paper, paper.questions.find(row => row.uid === uid));
      if (grid) reader = bindReader(grid, saved, trackQuestion);
      for (const box of root.querySelectorAll(".question-box")) {
        box.addEventListener("focusin", () => trackQuestion(box.dataset.uid));
        box.addEventListener("pointerdown", () => trackQuestion(box.dataset.uid));
      }
      saveDesk = () => {
        reader?.save();
        saved.scroll = new Map([...root.querySelectorAll(panes)].map(node => [scrollKey(node), node.scrollTop]));
      };
      document.getElementById("free-study").onclick = async (event) => {
        if (!mock) return;
        if (mock.begun && !mock.report && !await experience.ask({
          title: "结束模拟", message: "结束本次模拟并返回自由研习？", trigger: event.currentTarget,
        })) return;
        pauseMock();
        mock = null;
        renderPage();
      };
      document.getElementById("timed-study").onclick = () => {
        if (reading || (mock && !mock.report)) return;
        mock = { key: paper.paper_key, begun: false, started: null, elapsed: 0, limit: paper.questions.length * 60000,
          answers: Object.create(null), report: null };
        renderPage();
      };
      bindMock(paper);

      const note = document.getElementById("paper-note");
      note.oninput = () => noteDrafts.set(paper.paper_key, note.value);
      document.getElementById("save-note-btn").onclick = () => {
        const txt = document.getElementById("paper-note").value.trim();
        const now = Math.floor(Date.now() / 1000);
        const idx = state.webRecords.notes.findIndex((n) => n.uid === paper.paper_key);
        if (idx >= 0) {
          state.webRecords.notes[idx] = { uid: paper.paper_key, paper_key: paper.paper_key, note: txt, updated_at: now };
        } else if (txt) {
          state.webRecords.notes.push({ uid: paper.paper_key, paper_key: paper.paper_key, note: txt, updated_at: now });
        }
        saveState();
        noteDrafts.delete(paper.paper_key);
        showToast("随篇札记已保存");
      };

      const questions = new Map(paper.questions.map((q) => [q.uid, q]));
      function pickAnswer(q, chosen, trigger) {
        if (!canAnswer) return;
        const bank = banks.get(q.section_id);
        if (bank?.exclusive && bank.used.get(chosen)?.some((row) => row.uid !== q.uid)) return;
        if (mock) {
          if (mockElapsed() >= mock.limit) { finishMock(paper); return; }
          mock.answers[q.uid] = chosen;
          // A normal mock choice changes no explanation or shared bank. Keep the reader, audio
          // and the other questions mounted, including in a full-paper overview.
          if (!bank && trigger) {
            for (const option of trigger.parentElement.querySelectorAll("[data-letter]")) {
              option.classList.toggle("selected", option === trigger);
              option.setAttribute("aria-pressed", String(option === trigger));
            }
            const jump = [...root.querySelectorAll("[data-sheet-jump]")].find(btn => btn.dataset.sheetJump === q.uid);
            if (jump) {
              jump.classList.add("is-picked");
              jump.closest("details").querySelector("summary").textContent =
                `答题卡 (${activeSheetQuestions.filter(chosenFor).length}/${activeSheetQuestions.length})`;
            }
            const section = parts.find(part => part.id === q.section_id);
            if (section) {
              const tab = [...root.querySelectorAll("[data-paper-section]")]
                .find(button => button.dataset.paperSection === section.id);
              const progress = tab?.querySelector(".section-progress");
              const done = section.questions.filter(chosenFor).length + section.tasks.filter(task => completedTasks.has(task.uid)).length;
              const total = section.questions.length + section.tasks.length;
              if (progress) {
                progress.textContent = done === total ? "✓" : done + "/" + total;
                if (done === total) progress.setAttribute("aria-label", "已完成");
              }
            }
            return;
          }
        } else {
          const day = skills.localDay();
          const answered = new Set(state.webRecords.attempts.filter((item) => item.paper_key === paper.paper_key &&
            item.chosen && skills.localDay(new Date(item.submitted_at * 1000)) === day).map((item) => item.uid));
          answered.add(q.uid);
          rememberQuestion(paper, q);
          recordAnswer({ ...q, paper_key: paper.paper_key }, chosen, paper.questions.every((item) => answered.has(item.uid)));
          saveState();
        }
        if (bank) {
          const siblings = parts.find((part) => part.id === q.section_id).questions;
          const next = siblings.slice(siblings.indexOf(q) + 1).find((row) => !chosenFor(row))
            || siblings.find((row) => row.uid !== q.uid && !chosenFor(row));
          focusedQuestions.set(bank.key, next?.uid || q.uid);
        }
        renderPage();
        if (!mock && !bank && trigger && matchMedia("(max-width: 959px)").matches) {
          const card = document.getElementById("paper-question-" + q.q_no);
          if (card?.closest(".workbench-paired")) {
            const picked = card.querySelector('[aria-pressed="true"]');
            reader?.showQuestion(card);
            picked?.focus({ preventScroll: true });
            const pane = card.closest(".workbench-questions");
            if (picked && pane) {
              const gap = picked.getBoundingClientRect().bottom - pane.getBoundingClientRect().bottom;
              if (gap > 0) pane.scrollTop += gap + 8;
            }
          }
        }
      }
      for (const button of root.querySelectorAll(".question-box .option-btn")) {
        button.onclick = () => pickAnswer(questions.get(button.dataset.uid), button.dataset.letter, button);
      }
      for (const button of root.querySelectorAll("[data-bank-option]")) {
        button.onclick = () => pickAnswer(banks.get(button.dataset.bankOption).current, button.dataset.letter);
      }
      for (const input of root.querySelectorAll("[data-bank-target]")) {
        input.onchange = () => {
          trackQuestion(input.value);
          focusedQuestions.set(banks.get(input.dataset.bankTarget).key, input.value);
          const id = input.dataset.bankTarget;
          renderPage();
          [...root.querySelectorAll("[data-bank-target]")].find((node) => node.dataset.bankTarget === id)?.focus({ preventScroll: true });
        };
      }
      for (const button of root.querySelectorAll("[data-focus-question]")) button.onclick = () => {
        const uid = button.dataset.focusQuestion;
        const bank = banks.get(questions.get(uid).section_id);
        focusedQuestions.set(bank.key, uid);
        renderPage();
        [...root.querySelectorAll("[data-focus-question]")].find((node) => node.dataset.focusQuestion === uid)?.focus({ preventScroll: true });
      };

      root.querySelectorAll(".bookmark-btn").forEach((btn) => {
        btn.onclick = () => {
          const uid = btn.dataset.uid;
          const existingIdx = state.webRecords.bookmarks.findIndex((b) => b.uid === uid);
          if (existingIdx >= 0) {
            state.webRecords.bookmarks.splice(existingIdx, 1);
          } else {
            const q = paper.questions.find((item) => item.uid === uid);
            state.webRecords.bookmarks.push({
              uid,
              paper_key: paper.paper_key,
              section: q.section || paper.section,
              q_no: q.q_no,
              updated_at: Math.floor(Date.now() / 1000),
            });
          }
          saveState();
          renderPage();
        };
      });

      if (!mock || mock.report) {
        if (mock?.report) mountVideo(root.querySelector("#mock-report"), paper, null);
        for (const node of root.querySelectorAll(".question-box[data-uid]")) {
          const q = questions.get(node.dataset.uid);
          if (q && latestAnswers.has(q.uid)) {
            if (chosenFor(q) !== q.answer) mountMistakeTags(node, q.uid);
            mountVideo(node, paper, q);
          }
        }
      }
      bindQuestionAI(root, paper.questions, paper);
    }

    return {
      render: renderWorkbench, route, restoreRoute, libraryFilters,
      snapshotView() {
        saveDesk?.();
        const desks = {};
        for (const [k, v] of deskPositions) {
          desks[k] = {
            mode: v.mode, height: v.height, index: v.index, source: v.source, questions: v.questions,
            scroll: v.scroll ? Object.fromEntries(v.scroll) : {},
          };
        }
        return { route: route(), filters: libraryFilters(), libraryY, desks };
      },
      restoreView(saved) {
        if (!saved) return;
        if (saved.desks) {
          deskPositions.clear();
          for (const [k, v] of Object.entries(saved.desks)) {
            deskPositions.set(k, { ...v, scroll: new Map(Object.entries(v.scroll || {})) });
          }
        }
        if (Number.isFinite(saved.libraryY)) libraryY = saved.libraryY;
        if (saved.route?.library) {
          restoreRoute(saved.route, saved.filters);
        } else if (saved.route) {
          libraryOpen = false;
          if (saved.route.section) sectionId = saved.route.section;
          expandedPaper = saved.route.overview && saved.route.key ? saved.route.key : "";
          workshopOpen = Boolean(saved.route.workshop);
        }
      },
      selectExam() { libExam = ""; libYear = ""; sectionId = ""; expandedPaper = ""; },
      mockPending: () => Boolean(mock && !mock.report),
      leave() {
        detachHeader?.();
        detachHeader = null;
        saveDesk?.();
        saveDesk = reader = null;
        expandedPaper = "";
        libraryOpen = false;
        if (typeof document !== "undefined" && document.body) delete document.body.dataset.mobileFocus;
        pauseMock();
        collectorSpeech.stop();
        disposeCollector?.();
        listeningPanel?.dispose();
        disposeCollector = listeningPanel = null;
      },
      isLibraryOpen: () => libraryOpen,
      openLibrary() { libraryOpen = true; },
      showObjectives() { sectionId = positions.get(state.activePaperKey) || ""; workshopOpen = false; expandedPaper = ""; libraryOpen = false; },
      navigateQuestion,
      resumeAt,
      locateHighlight,
      preparePrint() {
        const paper = paperByKey(state.activePaperKey);
        if (!paper.sections?.length || expandedPaper === paper.paper_key) return;
        printOverview = true;
        renderPage();
      },
      finishPrint() {
        if (!printOverview) return;
        printOverview = false;
        renderPage();
      },
    };
  }

  root.VerbaWorkbenchReading = { create, elapsedLabel, optionLayout, practiceSections };
})(typeof window === "undefined" ? globalThis : window);
