// Verba Folio Web Edition SPA
(function () {
  const STORAGE_KEY = "verba_folio_web_state_v1";
  const tools = window.VerbaStudyTools;
  const assistant = window.VerbaAssistant;
  const skills = window.VerbaVocabStudy;
  const paperLibrary = window.VerbaWebContent.create({
    enabled: window.VerbaAssetsConfig.papers,
    revision: window.VerbaAssetsConfig.paperRevision,
    indexRevision: window.VerbaAssetsConfig.indexRevision,
  });
  let loadingCatalog = window.VerbaAssetsConfig.papers;
  const ambient = new window.VerbaAmbientAudio.AmbientAudio();
  const ambientPresets = window.VerbaAmbientAudio.PRESETS;
  const collectorSpeech = new window.VerbaPronunciation((message) => showToast(message));
  const pluginManager = window.VerbaPlugins.createManager();
  const study = () => state.snapshot.vocab_study ||= skills.normalize({});
  function defaultState() {
    return {
      exam: "cet6",
      page: "today",
      preset: "oxford",
      dark: false,
      onboardingVersion: 0,
      starterVocabLoaded: false,
      starterPhonesVersion: 0,
      fonts: { ui: "", display: "", reading: "", mono: "" },
      activePaperKey: "cet6-2025-12-sample",
      customPapers: [],
      snapshot: {
        format: window.VerbaSync.LAN_FORMAT,
        study: null,
        vocabulary: [],
      },
      webRecords: {
        videoLinks: [],
        examSims: [],
        bookmarks: [],
        notes: [],
        attempts: [],
        mastery: [],
        compositions: [],
        highlights: [],
      },
      ai: {
        baseUrl: "https://api.openai.com/v1",
        apiKey: "",
        model: "gpt-4o-mini",
        mode: "general",
        activeThread: "general",
        threads: { general: [] },
      },
      cloud: {
        mode: "gist",
        token: "",
        gistId: "",
        repo: "",
        branch: "main",
        user: "",
        lastSyncAt: 0,
      },
    };
  }

  let focusControls;
  let hadStoredState = false;
  let paperChosen = false;
  let lastSavedState = null;
  let lastWriteParent;
  let storageMergeCount = 0;
  let state = loadState();
  let lastStudyPage = state.page === "login" ? "today" : state.page;
  const storageWriter = window.VerbaStateStorage.createWriter(writeState);
  const syncSignature = () => {
    const { vocab_study, ...snapshot } = state.snapshot;
    return JSON.stringify([snapshot, state.webRecords,
      vocab_study && Object.values(vocab_study).some((part) => Object.keys(part).length) ? vocab_study : null]);
  };
  let savedStudy = syncSignature();
  const experience = window.VerbaExperience;
  const appearance = window.VerbaAppAppearance.create({
    state, skills, study, mergeSavedProgress, saveState, experience,
    navigate: (page) => navigate(page), renderPage: () => renderPage(), bindAccountEntry,
    openWelcomeGuide: () => openWelcomeGuide(), openSyncHelp: (topic) => openSyncHelp(topic),
  });
  const { applyAppearance, applyZen, toggleZen, cycleTheme, readingScale, renderSettings } = appearance;
  const { openAssistant, renderAssistant, questionAiButtons, bindQuestionAI } = window.VerbaAppAssistant.create({
    state, allPapers, tools, assistant, experience, escapeHtml, showToast, saveState,
    navigate: (page) => navigate(page), renderPage: () => renderPage(),
  });
  const reviewAllowed = () => !window.ExamRoom.active() && !workbenchPage.mockPending() && !drillPending();
  function mountMistakeTags(parent, uid) {
    window.VerbaMistakeTags.mount(parent, uid, {
      state, saveState, scheduleSave, mergeSavedProgress, showToast, reviewAllowed,
    });
  }
  function mountVideo(parent, paper, question) {
    window.VerbaVideoPanel.mount(parent, paper, question, {
      state, saveState, permitted: reviewAllowed,
    });
  }
  const { recordAnswer, setMastery, currentMistakes, startRedo, renderMistakes, drillPending,
          snapshotView: snapshotMistakes, restoreView: restoreMistakes } = window.VerbaAppReview.create({
    mountVideo, mountMistakeTags, reviewAllowed,
    state, tools, allPapers, paperByKey, questionLookup, showToast, saveState, escapeHtml, questionAiButtons, bindQuestionAI,
    navigate: (page) => navigate(page), renderPage: () => renderPage(),
    openQuestion: openPaperQuestion,
    openLibrary: () => { workbenchPage.openLibrary(); navigate("workbench"); },
    openHighlight: async (row) => {
      const paper = allPapers().find((paper) => paper.paper_key === row.paper_key);
      if (!paper) { showToast("此设备没有对应试卷。"); return; }
      if (await openPaperCommand(paper)) workbenchPage.locateHighlight(row);
    },
  });
  const { renderAnalytics } = window.VerbaAppAnalytics.create({
    state, tools, statsSummary, currentMistakes, focusSummary, openReviewQueue,
  });
  const syncController = window.VerbaSyncPage.createController(state, { saveState, applyAppearance, updateSyncBadge,
    mergeSavedProgress, canSync: () => reviewAllowed() && !window.ExamRoom.read() &&
      !document.querySelector("#ws-editor, .composition-editor") });
  const vocabularyPage = new window.VerbaVocabPage.VocabularyPage({
    exam: () => state.exam,
    anki: rows => window.ExamTools.anki(rows, state),
    snapshot: () => state.snapshot,
    escape: escapeHtml,
    save: saveState,
    holdDialog: dialog => holdDialog(dialog),
    mergeSavedProgress,
    toast: showToast,
    paperKnown: (key) => allPapers().some((paper) => paper.paper_key === key),
    openPaper: openPaperQuestion,
    ask: (card, source = window.VerbaSync.wordContexts(card.contexts)[0]) =>
      openAssistant("vocabulary", source?.paper_key, assistant.wordPrompt(card, source), { title: source?.title }),
    askSimilar: (card, rows) => {
      const source = window.VerbaSync.wordContexts(card.contexts)[0];
      const words = [card, ...rows].map((row) => row.term + " · " + (row.meaning || "暂无释义"));
      openAssistant("vocabulary", source?.paper_key, "请辨析这组形近易混词，说明词义、拼写和典型用法。\n" + words.join("\n"), { title: source?.title });
    },
  });

  const examHost = {
    refresh: () => renderPage(),
    suspend: () => {
      document.querySelector("dialog.smart-round[open]")?.close();
      workbenchPage.leave();
      workbenchPage.clearClock();
      window.Writing?.stop();
      document.getElementById("page-root").replaceChildren();
    },
  };

  async function fullExam(paper, report) {
    const pending = window.ExamRoom.read();
    if (!pending && !reviewAllowed()) { showToast("请先结束当前练习。"); return; }
    const key = pending?.paper_key || report?.paper_key || paper?.paper_key;
    try {
      if (paperLibrary.get(key)?.online) {
        try { await paperLibrary.loadPaper(key); }
        catch (error) { if (!pending && !report) throw error; }
      }
      let source = allPapers().find(p=>p.paper_key===key && !p.online);
      if (!source && pending) return window.ExamRoom.missingPaper(examHost, pending);
      if (!source && report) {
        source = {paper_key:key, title:paperLibrary.get(key)?.title || key, exam:report.exam,
          questions:[], tasks:[], missing:true};
      }
      if (!source) throw new Error();
      await window.ExamRoom.open(source, {
        state, showToast, saveState, recordAnswer, mountVideo, mountMistakeTags,
        ...examHost,
      }, pending ? null : report);
    } catch (err) {
      console.warn("Exam source unavailable", err);
      if (!window.ExamRoom.active()) {
        document.body.removeAttribute("data-in-exam");
        renderPage();
      }
      showToast("请先缓存原卷 "+key+" 再继续。");
    }
  }
  const workbenchPage = window.VerbaWorkbenchPage.create({
    fullExam,
    mountVideo, mountMistakeTags, reviewAllowed,
    state, allPapers, allPapersForExam, paperByKey, readingScale, experience, saveState, scheduleSave, flushSave,
    renderPage: () => renderPage(), routeChanged: () => recordRoute(), back: destination => goBack("today", destination),
    escapeHtml, showToast, openPaperCommand, openAssistant, questionAiButtons, bindQuestionAI, recordAnswer, startRedo,
    tools, skills, study, assistant, collectorSpeech, mergeSavedProgress,
  });


  let pendingStudioTask = null;
  let pendingStudyPosition = null;

  function unfinishedDraft(row) {
    return !row.deleted && !row.completed_at && row.selfScore == null && row.paper_key && row.uid &&
      typeof row.draft === "string" && row.draft.trim();
  }
  function continueTarget() {
    const entry = experience.studyPosition(state.exam);
    const { compositions, attempts } = state.webRecords;
    if (entry?.kind === "writing" && compositions.some(row => unfinishedDraft(row) &&
        row.paper_key === entry.key && row.uid === entry.uid)) return entry;
    const papers = new Map(allPapers().map(item => [item.paper_key, item]));
    function available(key, uid) {
      const paper = papers.get(key);
      if (!paper) return loadingCatalog && /^(cet4|cet6|kaoyan)-/.test(key) && window.ExamKit.examOf(key) === state.exam;
      return paper.exam === state.exam && (!uid || paper.online || paper.questions.some(q => q.uid === uid));
    }
    if (entry && entry.kind !== "writing" && available(entry.key, entry.uid)) return entry;

    // Older archives and other devices have no local cursor. Reuse their latest unfinished work.
    let latest = -1, target = null;
    for (const row of compositions) {
      const course = row.exam || papers.get(row.paper_key)?.exam || window.ExamKit.examOf(row.paper_key);
      const at = Number(row.updated_at || 0);
      if (unfinishedDraft(row) && course === state.exam && at > latest) {
        target = {kind:"writing", key:row.paper_key, uid:row.uid};
        latest = at;
      }
    }
    const lastByPaper = new Map();
    for (const row of attempts) {
      if (row.sim_id || !row.uid || !row.paper_key) continue;
      const previous = lastByPaper.get(row.paper_key);
      if (!previous || Number(row.submitted_at) >= Number(previous.submitted_at)) lastByPaper.set(row.paper_key, row);
    }
    for (const row of lastByPaper.values()) {
      const at = Number(row.submitted_at || 0);
      if (row.chosen && !row.round_finished && at > latest && available(row.paper_key, row.uid)) {
        target = {kind:"question", key:row.paper_key, uid:row.uid, number:row.q_no};
        latest = at;
      }
    }
    return target;
  }
  function prepareContinuation(entry) {
    if (entry.kind === "writing") {
      pendingStudioTask = { resume: { paper_key: entry.key, uid: entry.uid } };
      return "studio";
    }
    paperChosen = true;
    state.activePaperKey = entry.key;
    pendingStudyPosition = entry;
    workbenchPage.showObjectives();
    return "workbench";
  }
  let studyAssetsBooted = false;
  function ensureStudyAssets() {
    if (studyAssetsBooted) return;
    studyAssetsBooted = true;
    loadStarterVocab().then((added) => {
      if (added && state.page === "today") renderPage();
      if (added && state.page === "vocab") vocabularyPage.refreshPersonal();
    });
    loadPaperCatalog().then(() => {
      if (window.ExamRoom.read()) fullExam();
    });
  }

  const { navigate, recordRoute, goBack, goHome, holdDialog, coverAccount, setExam, renderPage, openWelcomeGuide, openSyncHelp, setSidebar, requestedRoute,
          restoreReloadState, restoreReloadScroll } =
    window.VerbaAppRouter.create({
      state, saveState: saveInMemoryOnFailure, shouldPersist: (page) => hadStoredState || page !== "login",
      onNavigate: () => updateSyncBadge(),
      allPapersForExam, applyZen, workbench: workbenchPage,
      clearPageClock: () => workbenchPage.clearClock(),
      leaveVocab: () => vocabularyPage.leave(), leaveWorkbench: () => { pendingStudyPosition = null; workbenchPage.leave(); },
      viewHooks: {
        snapshotWorkbench: () => workbenchPage.snapshotView(),
        restoreWorkbench: (saved) => workbenchPage.restoreView(saved),
        snapshotMistakes,
        restoreMistakes,
        snapshotVocab: () => vocabularyPage.snapshotView(),
        restoreVocab: (saved) => vocabularyPage.restoreView(saved),
        snapshotStudio: () => window.Writing?.snapshotView?.() || null,
        restoreStudio: (saved) => window.Writing?.restoreView?.(saved),
      },
      renderers: {
        today: renderToday, vocab: (root) => vocabularyPage.render(root),
        studio: (root) => {
          const handoff = pendingStudioTask;
          pendingStudioTask = null;
          return window.Writing.render(root, { state, saveState: saveInMemoryOnFailure, scheduleSave, mergeSavedProgress, openAssistant, escapeHtml, showToast, initialTask: handoff });
        },
        workbench: renderWorkbench, mistakes: renderMistakes, analytics: root => {
          renderAnalytics(root);
          window.ExamRoom.chart(root,{state,reopen: row=>fullExam(null,row)});
          window.ExamTools.booklet(root,state,currentMistakes,allPapers);
        },
        assistant: renderAssistant, settings: renderSettings,
        plugins: (root) => window.VerbaPlugins.renderCenter(root, pluginManager, pluginHost()),
        plugin: (root, id) => window.VerbaPlugins.renderPluginWorkspace(root, id, pluginManager, pluginHost()),
        login: root => {
          root.replaceChildren(document.getElementById("account-view").content.cloneNode(true));
          root.querySelector(".account-back").onclick = () => goBack("today");
          root.querySelector(".account-start").onclick = () => {
            ensureStudyAssets();
            const entry = continueTarget();
            navigate(entry ? prepareContinuation(entry) : lastStudyPage || "today");
          };
          syncController.verba.mount(root.querySelector("#vf-cloud"), root.querySelector(".vf-header"), true);
        },
        sync: (root) => window.VerbaSyncPage.render(root,
          { state, openSyncHelp, saveState, showToast, applyAppearance, exportBackup, syncController,
            progressVersion: () => {
              // A second tab's write may be visible before its storage event arrives.
              mergeSavedProgress(undefined, true);
              return `${state.cloud.revision || 0}:${storageMergeCount}`;
            } }),
      },
    });

  function loadState() {
    const base = defaultState();
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) {
        const storedAppearance = window.VerbaExperience?.readAppearance?.();
        if (storedAppearance) {
          base.preset = storedAppearance.preset;
          base.snapshot.vocab_study = window.VerbaVocabStudy.normalize({});
          window.VerbaVocabStudy.setSetting(base.snapshot.vocab_study, "theme_mode", storedAppearance.mode);
        }
        return base;
      }
      hadStoredState = true;
      const parsed = JSON.parse(raw);
      if (!window.VerbaVocabCore.isObject(parsed)) throw new Error("本地学习档案格式无效。");
      lastSavedState = raw;
      const saved = {
        ...base,
        ...parsed,
        fonts: { ...base.fonts, ...(parsed.fonts || {}) },
        snapshot: window.VerbaSync.normalizeSnapshot(parsed.snapshot),
        webRecords: window.VerbaSync.normalizeWebRecords(parsed.webRecords),
        ai: { ...base.ai, ...(parsed.ai || {}), threads: { ...base.ai.threads, ...((parsed.ai && parsed.ai.threads) || {}) } },
        cloud: { ...base.cloud, ...(parsed.cloud || {}) },
      };
      const { global: legacy, ...threads } = saved.ai.threads;
      saved.ai.threads = { ...threads, general: threads.general?.length ? threads.general : legacy || [] };
      if (saved.ai.activeThread === "global") saved.ai.activeThread = "general";
      saved.ai.mode = { hint: "options", passage: "sentence", grade: "composition", vocab: "vocabulary" }[saved.ai.mode]
        || (Object.hasOwn(assistant.MODES, saved.ai.mode) ? saved.ai.mode : "general");
      saved.customPapers = (Array.isArray(parsed.customPapers) ? parsed.customPapers : []).flatMap((paper) => {
        try { return [tools.normalizePaper(paper)]; } catch { return []; }
      });
      if (saved.dark && !saved.snapshot.vocab_study?.settings?.theme_mode) {
        saved.snapshot.vocab_study ||= window.VerbaVocabStudy.normalize({});
        window.VerbaVocabStudy.setSetting(saved.snapshot.vocab_study, "theme_mode", "dark");
      }
      return saved;
    } catch {
      return base;
    }
  }

  function reportStorageFailure(error) {
    const status = document.getElementById("ws-saved");
    if (status) status.textContent = "未保存";
    const warning = document.getElementById("storage-warning");
    const message = error.name === "QuotaExceededError"
      ? "浏览器存储空间已满。未保存的学习记录仍在此页，请先导出备份，释放空间后重试。"
      : "浏览器暂时无法保存。未保存的学习记录仍在此页，请先导出备份或重试保存。";
    if (!warning) { showToast(message); return; }
    warning.querySelector("span").textContent = message;
    warning.hidden = false;
  }

  function reconcileStored(before, raw) {
    const outside = JSON.parse(raw);
    if (!window.VerbaVocabCore.isObject(outside)) throw new Error("本地学习档案格式无效。");
    const result = window.VerbaStateStorage.reconcile(state, JSON.parse(before || "{}"), outside, tools.normalizePaper);
    if (result.changed) storageMergeCount++;
    if (result.conflict) showToast("另一标签页同时修改了同一条记录。已合并学习进度，请检查该记录。");
    return result.changed;
  }

  function mergeSavedProgress(event, requireRead = false) {
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      let changed = false;
      if (stored && stored !== lastSavedState) {
        changed = reconcileStored(lastSavedState, stored);
        lastSavedState = stored;
      }
      // If two tabs wrote from the same storage value, the event can carry a
      // branch that was overwritten before we could read it from localStorage.
      if (event?.newValue && event.newValue !== stored && event.oldValue === lastWriteParent) {
        if (reconcileStored(event.oldValue, event.newValue)) {
          showToast("检测到两个标签页同时保存，已保留并重新保存合并后的学习记录。");
          scheduleSave();
          changed = true;
        }
      }
      return changed;
    } catch (error) {
      if (requireRead) throw error;
      reportStorageFailure(error);
      return false;
    }
  }

  function writeState() {
    const previousRevision = state.cloud.revision;
    let signature, serialized;
    try {
      mergeSavedProgress(undefined, true);
      signature = syncSignature();
      window.VerbaSync.trackChanges(state.cloud, savedStudy, signature);
      // Opening an account must not replace the study destination for “继续学习”.
      if (state.page !== "login") lastStudyPage = state.page;
      serialized = JSON.stringify(state.page === "login" ? { ...state, page: lastStudyPage } : state);
      if (serialized !== lastSavedState) localStorage.setItem(STORAGE_KEY, serialized);
    } catch (error) {
      state.cloud.revision = previousRevision;
      reportStorageFailure(error);
      throw error;
    }
    if (serialized !== lastSavedState) {
      lastWriteParent = lastSavedState;
      hadStoredState = true;
    }
    savedStudy = signature;
    lastSavedState = serialized;
    const warning = document.getElementById("storage-warning");
    if (warning) warning.hidden = true;
    const status = document.getElementById("ws-saved");
    if (status?.textContent) status.textContent = "已保存到本机";
    updateSyncBadge();
    refreshAmbient();
    if (state.cloud.revision !== previousRevision) syncController.schedule();
  }

  function saveState() { return storageWriter.flush(true); }
  function saveInMemoryOnFailure() {
    try { saveState(); } catch { /* The shell warning keeps a retry available. */ }
  }
  function scheduleSave() { storageWriter.schedule(); }
  function flushSave() {
    try { storageWriter.flush(); } catch { /* Keep pending edits in memory for manual retry. */ }
  }

  function showToast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(el._timer);
    el._timer = setTimeout(() => el.classList.add("hidden"), 2800);
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }


  function allPapers() {
    return [...paperLibrary.entries(), ...window.VERBA_SAMPLE_PAPERS, ...state.customPapers];
  }

  function renderWorkbench(root) {
    // Browsing the catalogue never needs to load the selected paper.
    if (workbenchPage.isLibraryOpen()) return workbenchPage.render(root);
    const paper = paperLibrary.get(state.activePaperKey);
    const waitingForDefault = !hadStoredState && !paperChosen;
    const waitingForSelected = !paper && !allPapers().some((entry) => entry.paper_key === state.activePaperKey);
    if (loadingCatalog && (waitingForDefault || waitingForSelected)) {
      root.innerHTML = '<h1 class="page-title">研习案台</h1><section class="card"><p role="status">正在读取真题目录…</p></section>';
      return;
    }
    if (!paper?.online) {
      const entry = pendingStudyPosition;
      pendingStudyPosition = null;
      if (entry && !allPapers().some(item => item.paper_key === entry.key && item.exam === state.exam)) {
        workbenchPage.openLibrary();
        showToast("此设备暂无上次的试卷，请从题库重新选择。");
      }
      workbenchPage.render(root);
      if (entry && !workbenchPage.isLibraryOpen()) requestAnimationFrame(() => {
        if (state.page === "workbench" && state.activePaperKey === entry.key && !workbenchPage.isLibraryOpen())
          workbenchPage.resumeAt(entry);
      });
      return;
    }
    workbenchPage.leave();
    const key = paper.paper_key;
    const active = () => state.page === "workbench" && state.activePaperKey === key && status.isConnected;
    root.innerHTML = `
      <div class="page-header"><div><h1 class="page-title">研习案台</h1><p class="page-sub">${escapeHtml(paper.title)}</p></div>
        <select id="paper-picker" class="select-control" aria-label="研习试卷">${allPapers().map((entry) =>
          `<option value="${escapeHtml(entry.paper_key)}" ${entry.paper_key === key ? "selected" : ""}>${escapeHtml(entry.title)}</option>`).join("")}</select>
      </div>
      <section class="card"><p id="paper-load-status" role="status">正在加载本套真题…</p>
        <div class="row"><button type="button" class="btn-secondary" id="paper-retry" hidden>重新加载</button>
        <button type="button" class="btn-quiet" id="paper-sample">打开示例卷</button></div></section>`;
    const status = root.querySelector("#paper-load-status");
    const retry = root.querySelector("#paper-retry");
    root.querySelector("#paper-sample").onclick = () => openPaperCommand(
      window.VERBA_SAMPLE_PAPERS.find((entry) => entry.exam === paper.exam) || window.VERBA_SAMPLE_PAPERS[0]);
    root.querySelector("#paper-picker").onchange = (event) => openPaperCommand(paperByKey(event.target.value));
    const load = () => {
      retry.hidden = true;
      status.textContent = "正在加载本套真题…";
      return paperLibrary.loadPaper(key).then(() => { if (active()) renderPage(); }).catch(() => {
        if (!active()) return;
        status.textContent = "无法加载本套真题。联网打开后，这套题可供离线练习。";
        retry.hidden = false;
      });
    };
    retry.onclick = load;
    load();
  }

  function openAccount() {
    navigate("login");
  }

  function bindAccountEntry(button) {
    button.onclick = openAccount;
    updateAccountEntry(button, syncController.verba.accountAction);
  }

  function updateAccountEntry(button, action) {
    const login = action === "登录";
    button.textContent = login && button.id !== "quick-sync-btn" ? "登录 / 注册" : action;
    if (button.classList.contains("today-account")) {
      button.classList.remove("btn-primary");
      button.classList.add("btn-secondary");
      return;
    }
    button.classList.toggle("btn-primary", login);
    button.classList.toggle("btn-secondary", !login);
  }

  function updateSyncBadge() {
    const sync = window.VerbaSync;
    const target = sync.cloudTarget(sync.cloudConfig(state.cloud));
    const live = syncController.verba.status;
    const action = syncController.verba.accountAction;
    for (const button of document.querySelectorAll("[data-account-entry]")) updateAccountEntry(button, action);
    const quick = document.getElementById("quick-sync-btn");
    const pending = live ? live === "待同步" || live === "需要处理" : sync.hasUnsynced(state.cloud, target);
    const offline = !navigator.onLine;
    const connection = navigator.connection;
    const weak = !offline && (["slow-2g", "2g"].includes(connection?.effectiveType) || connection?.rtt >= 800);
    const failed = Boolean(target && state.cloud.autoSync && state.cloud.autoError === target);
    const quickBackup = state.page !== "today" && !["sync", "login"].includes(state.page) &&
      action === "登录" && !!target && (pending || failed) && !offline;
    quick.toggleAttribute("data-backup", quickBackup);
    updateAccountEntry(quick, coverAccount() ? "返回首页" : quickBackup ? "立即同步" :
      ["sync", "login"].includes(state.page) ? "返回" : action);
    const text = live || (offline ? "离线模式 · 本地可用" : failed ? "自动同步未完成" : weak ? "网络较慢 · 可先练习本地内容" : pending ? "有未同步变更"
      : target ? (state.cloud.checkpoints?.[target] ? "云端同步完成" : "云端已配置") : "本机保存 · 登录后可同步");
    const sidebarLabel = document.getElementById("sidebar-account-label");
    const displayName = action === "登录" ? "登录 / 注册" : (syncController.verba.username || action);
    sidebarLabel.textContent = displayName;
    for (const id of ["sync-badge", "mobile-sync-badge"]) {
      const badge = document.getElementById(id);
      const message = id === "sync-badge" && text === "本机保存 · 登录后可同步" ? "本机保存" : text;
      if (badge.textContent !== message) badge.textContent = message;
      badge.classList.toggle("sync-pending", pending || failed);
    }
    document.getElementById("mobile-sync-badge").hidden = !pending && !offline && !weak && !failed;
    document.querySelector("#sidebar [data-quick-sync]").hidden = !!live || (!pending && !failed) || offline;
  }

  async function loadStarterVocab() {
    const STARTER_PHONES_VERSION = 1;
    if (state.starterVocabLoaded && Number(state.starterPhonesVersion || 0) >= STARTER_PHONES_VERSION) return false;
    try {
      const res = await fetch("./words.tsv");
      if (!res.ok) return false;
      const text = await res.text();
      const core = window.VerbaVocabCore;
      const rows = core.parseWordList(text).map((row) => core.normalizeWord(row)).filter(Boolean);
      if (!rows.length) return false;
      const cards = state.snapshot.vocabulary;
      let changed = false;
      if (!state.starterVocabLoaded && !cards.length) {
        changed = window.VerbaVocabPage.addWords(cards, rows, true) > 0;
      } else if (cards.length) {
        const index = new Map(rows.map((row) => [core.wordKey(row.term), row]));
        for (const card of cards) {
          const starter = index.get(core.wordKey(card.term));
          if (!starter) continue;
          for (const key of ["usphone", "ukphone"]) {
            if (!card[key] && starter[key]) {
              card[key] = starter[key];
              changed = true;
            }
          }
        }
      }
      state.starterVocabLoaded = true;
      state.starterPhonesVersion = STARTER_PHONES_VERSION;
      saveInMemoryOnFailure();
      return changed;
    } catch {
      // Ignore if offline without words.tsv
      return false;
    }
  }

  function paperByKey(key) {
    return allPapers().find((p) => p.paper_key === key) || window.VERBA_SAMPLE_PAPERS[0];
  }

  function allPapersForExam() {
    const papers = allPapers();
    const list = papers.filter((p) => p.exam === state.exam);
    return list.length ? list : papers;
  }

  function questionLookup() {
    const map = new Map();
    allPapers().forEach((paper) => {
      paper.questions.forEach((q) => map.set(q.uid, { ...q, paper_key: paper.paper_key, paper_title: paper.title, exam: paper.exam }));
    });
    return map;
  }

  function statsSummary(now = Date.now() / 1000) {
    const cards = state.snapshot.vocabulary || [];
    const dueCards = cards.filter((c) => window.VerbaVocabCore.isDue(c, now));
    const attempts = state.webRecords.attempts || [];
    const desktopSessions = (state.snapshot.study && state.snapshot.study.sessions) || [];
    const correct = attempts.filter((a) => Number(a.is_correct) === 1 || a.chosen === a.answer).length;
    const acc = attempts.length ? `${Math.round((correct / attempts.length) * 100)}%` : "—";
    return {
      cards: cards.length,
      due: dueCards.length,
      attempts: attempts.length,
      desktopSessions: desktopSessions.length,
      acc,
      notes: state.webRecords.notes.length,
    };
  }

  function renderToday(root) {
    const today = new Date();
    const s = statsSummary(+today / 1000);
    const papers = allPapersForExam();
    const scores = window.VerbaVocabStudy;
    const study = state.snapshot.vocab_study || scores.normalize({});
    const goal = scores.setting(study, "daily_goal");
    const daily = scores.dailySummary(study, 1, today);
    const words = daily.words + daily.reviews;
    const goalCaption = daily.words && !daily.reviews ? "今日已拼" : "今日已练";
    const target = scores.setting(study, "exam_target");
    const examDate = scores.setting(study, "exam_date");
    const day = scores.localDay(today);
    const days = tools.countdown(examDate, day);
    const countdown = days === null ? "设置日期后显示倒计时" : days > 0 ? `距考试还有 ${days} 天`
      : days === 0 ? "今天考试" : `考试日期已过 ${-days} 天`;
    const questions = currentMistakes({ pending: true, kind: "wrong", query: "", paper: "" }).length;
    const errors = scores.errorWords(study, state.snapshot.vocabulary).filter((row) => !row.cleared).length;
    const dueTags = new Map();
    for (const card of window.VerbaVocabCore.reviewQueue(state.snapshot.vocabulary, {}, +today / 1000)) {
      for (const tag of card.tags || []) dueTags.set(tag, (dueTags.get(tag) || 0) + 1);
    }
    const topTags = [...dueTags].sort(([a, x], [b, y]) => y - x || a.localeCompare(b)).slice(0, 8);
    const practice = !!window.VerbaSmartRound.lastRound(day) || tools.completedPractice(state.webRecords.attempts, state.snapshot.study?.sessions || [],
      state.webRecords.compositions, allPapers(), day, scores.localDay);
    const clearedToday = [...state.webRecords.mastery, ...(state.snapshot.study?.wrong_book || [])]
      .some(row => row.resolved && scores.localDay(new Date(tools.activityTime(row.updated_at))) === day)
      || Object.values(study.cleared || {}).some(row => row.value && scores.localDay(new Date(row.at)) === day);
    const done = tools.checklist({ words, goal, due: s.due, cards: s.cards, questions, errors, clearedToday, practice });
    const tasks = [
      ["词汇温故", `${s.due} 张到期 · ${goalCaption} ${words} / ${goal} 词`, "开始温故"],
      ["错题与错词", done[1] === null ? "暂无待攻克的错题与错词" : done[1] ? "已完成今天的错题复习" :
        `${questions} 道待攻克错题 · ${errors} 个待攻克错词`, questions ? "重练错题" : errors ? "打开错词本" : "查看记录"],
      ["真题与写译", practice ? "今天已完成练习" : "完成一套真题或一篇写译", "进入案台"],
    ];
    const position = continueTarget();
    const drafts = [...(state.webRecords.compositions || [])]
      .filter(unfinishedDraft)
      .sort((a, b) => Number(b.updated_at || 0) - Number(a.updated_at || 0));
    const activeDraft = (position?.kind === "writing" && drafts.find(row =>
      row.paper_key === position.key && row.uid === position.uid)) || drafts.find(row => row.exam === state.exam) || drafts[0];
    const draftTitle = activeDraft && (allPapers().find(p => p.paper_key === activeDraft.paper_key)?.title ||
      [{ cet4: "四级", cet6: "六级", kaoyan: "考研" }[activeDraft.exam],
        activeDraft.customPrompt ? "自拟题目" : activeDraft.type === "translation" ? "翻译" : "写作"].filter(Boolean).join(" · "));
    const draftText = activeDraft?.draft.trim() || "";
    const lastPaper = position && position.kind !== "writing" && papers.find(p => p.paper_key === position.key);
    const listening = position?.kind === "listening";
    const progress = !lastPaper ? "" : listening
      ? "听力 · " + [Math.floor(position.seconds / 60), Math.floor(position.seconds % 60)].map(v => String(v).padStart(2, "0")).join(":")
      : (position.number ? "上次做到第 " + position.number + " 题" : "上次答题位置");
    const isDefaultSample = String(state.activePaperKey || "").endsWith("-sample") && papers[0] && !String(papers[0].paper_key || "").endsWith("-sample");
    const featuredPaper = lastPaper || (isDefaultSample
      ? papers[0]
      : (papers.find((p) => p.paper_key === state.activePaperKey) || papers[0]));
    const enabledPlugins = pluginManager.enabledPlugins();
    const monthDay = `${today.getMonth() + 1} 月 ${today.getDate()} 日`;
    root.innerHTML = `
      <header class="page-header today-header-minimal">
        <div class="row space-between today-header-top">
          <div>
            <h1 class="page-title">今日日课</h1>
            <p class="page-sub">${monthDay}</p>
          </div>
          <div class="row today-header-actions">
            <button id="sprint-countdown" class="countdown-pill" aria-controls="today-schedule" aria-expanded="false">${countdown}</button>
            <button class="btn-secondary today-account" type="button" data-account-entry>登录 / 注册</button>
          </div>
        </div>
        <div class="today-countdown-strip sprint-card" id="today-schedule" hidden>
          <div class="row sprint-fields">
            <label for="sprint-target" class="muted">目标考试</label>
            <select id="sprint-target" class="select-control">
              ${Object.entries(tools.EXAMS).map(([id, title]) =>
                `<option value="${id}" ${target === id ? "selected" : ""}>${title}</option>`).join("")}
            </select>
            <label for="sprint-date" class="muted">考试日期</label>
            ${window.VerbaDateField.markup("sprint-date", examDate, escapeHtml)}
          </div>
        </div>
      </header>

      <section class="card round-launch" data-smart-round aria-label="今日智能一轮"></section>

      <div class="today-focus-grid">
        <section class="card today-continue-card">
          <div class="row space-between today-card-head">
            <h2 class="card-title">继续学习</h2>
            <button class="btn-quiet" type="button" id="go-papers-all">全部真题 →</button>
          </div>
          <div class="today-continue-list">
            ${activeDraft ? `
              <div class="today-continue-item">
                <div class="today-continue-body">
                  <span class="today-item-kicker">未完成写译草稿</span>
                  <strong class="today-continue-title">${escapeHtml(draftTitle)}</strong>
                  <div class="muted today-continue-excerpt">${draftText.length > 64 ? "…" : ""}${escapeHtml(draftText.slice(-64))}</div>
                </div>
                <button class="${lastPaper ? "btn-secondary" : "btn-primary"}" type="button" id="resume-draft-btn">继续写译</button>
              </div>` : ""}
            ${featuredPaper ? `
              <div class="today-continue-item">
                <div class="today-continue-body">
                  <span class="today-item-kicker">${lastPaper ? escapeHtml(progress) : featuredPaper.paper_key === state.activePaperKey ? "上次研习" : "重点推荐"}</span>
                  <strong class="today-continue-title">${escapeHtml(featuredPaper.title)}</strong>
                  <div class="muted">${featuredPaper.count ?? featuredPaper.questions.length + (featuredPaper.tasks?.length || 0)} 道题 · 分大题精读与全真模考</div>
                </div>
                <button class="${activeDraft && !lastPaper ? "btn-secondary" : "btn-primary"} open-paper-btn" id="go-practice-top" data-paper="${escapeHtml(featuredPaper.paper_key)}">${lastPaper ? (listening ? "继续听力" : "继续答题") : "打开案台"}</button>
              </div>` : `<button class="btn-primary" id="go-practice-top" type="button">进入研习案台</button>`}
          </div>
          ${enabledPlugins.length ? `
            <div class="today-plugins-shelf">
              <div class="muted today-shelf-label">已启用扩展</div>
              <div class="row">
                ${enabledPlugins.slice(0, 2).map((p) =>
                  `<button class="btn-quiet" type="button" data-today-plugin="${escapeHtml(p.id)}">${escapeHtml(p.tabTitle || p.name)}</button>`).join("")}
              </div>
            </div>` : ""}
        </section>

        <section class="card today-progress-card">
          <div class="row space-between today-card-head">
            <h2 class="card-title">今日任务与进度</h2>
            <button class="btn-quiet" type="button" data-today-analytics>学情析微 →</button>
          </div>
          <div class="daily-goal-card daily-goal-compact">
            <label for="daily-goal-progress" class="goal-summary">${goalCaption} ${words} / ${goal} 词 · 连续 ${scores.studyStreak(study, today)} 天</label>
            <progress id="daily-goal-progress" max="${goal}" value="${Math.min(words, goal)}"></progress>
            <p id="today-focus" class="muted">${focusSummary(study)}</p>
          </div>
          <details class="daily-checklist" ${matchMedia("(min-width: 921px)").matches ? "open" : ""}>
            <summary>今日清单 ${done.filter(Boolean).length} / ${done.filter(item => item !== null).length}${practice ? " · 今天已完成练习" : ""}</summary>
          <ul class="sprint-list sprint-list-compact">
            ${tasks.map(([title, detail, action], i) => `<li data-step="${i}" data-done="${done[i] ?? "skip"}">
              <div class="sprint-step-main"><span class="sprint-check" role="img" aria-label="${done[i] === null ? "无需练习" : done[i] ? "已完成" : "待完成"}">${done[i] === null ? "—" : done[i] ? "✓" : "○"}</span>
                <div class="sprint-step-copy"><strong>${title}</strong><div class="muted">${detail}</div></div></div>
              <button class="btn-secondary" data-sprint-action="${i}">${action}</button></li>`).join("")}
          </ul>
          ${topTags.length ? `<div class="row sprint-tags" aria-label="按标签复习到期词卡">${topTags.slice(0, 5).map(([tag, count]) =>
            `<button class="btn-quiet" type="button" data-due-tag="${escapeHtml(tag)}">${escapeHtml(tag)} · ${count}</button>`).join("")}</div>` : ""}
          </details>
        </section>
      </div>
    `;
    window.VerbaSmartRound.mount(root.querySelector("[data-smart-round]"), {
      state, allPapers, reviewAllowed, currentMistakes, recordAnswer, setMastery, mountMistakeTags, renderPage,
      holdDialog, paperLibrary,
      escapeHtml, showToast, mergeSavedProgress, saveState: saveInMemoryOnFailure, flushSave,
      updateDraft: workbenchPage.updateDraft,
      rateWord: (card, grade, polysemy) => polysemy
        ? vocabularyPage.recordQuick(card, grade, "polysemy", [])
        : vocabularyPage.recordQuick(card, grade, skills.PERSONAL_BOOK),
    });
    bindAccountEntry(root.querySelector("[data-account-entry]"));
    const schedule = root.querySelector("#today-schedule");
    const countdownButton = root.querySelector("#sprint-countdown");
    countdownButton.onclick = () => {
      schedule.hidden = !schedule.hidden;
      countdownButton.setAttribute("aria-expanded", String(!schedule.hidden));
    };
    root.querySelector("#sprint-target").onchange = (event) => {
      skills.setSetting(state.snapshot.vocab_study ||= scores.normalize({}), "exam_target", event.target.value);
      saveState();
    };
    window.VerbaDateField.bind(root.querySelector("#sprint-date"), (value) => {
      skills.setSetting(state.snapshot.vocab_study ||= scores.normalize({}), "exam_date", value);
      saveState();
      const left = tools.countdown(value, scores.localDay());
      root.querySelector("#sprint-countdown").textContent = left === null ? "设置日期后显示倒计时" :
        left > 0 ? `距考试还有 ${left} 天` : left === 0 ? "今天考试" : `考试日期已过 ${-left} 天`;
    });
    const actions = [() => {
      if (s.due) { openReviewQueue({}); return; }
      vocabularyPage.library = false;
      vocabularyPage.practicePaper = "";
      skills.setSetting(state.snapshot.vocab_study ||= scores.normalize({}), "active_book", "");
      navigate("vocab");
      vocabularyPage.setMode("flash");
    }, () => {
      const rows = currentMistakes({ pending: true, kind: "wrong", query: "", paper: "" });
      if (rows.some((row) => row.options?.length && row.answer)) startRedo(rows);
      else if (questions) navigate("mistakes");
      else if (errors) { navigate("vocab"); vocabularyPage.openErrorBook(); }
      else navigate("mistakes");
    }, () => {
      const exam = scores.setting(state.snapshot.vocab_study || study, "exam_target");
      const paper = allPapers().find((row) => row.exam === (exam.startsWith("kaoyan") ? "kaoyan" : exam));
      if (paper) openPaperCommand(paper);
      else navigate("workbench");
    }];
    root.querySelectorAll("[data-sprint-action]").forEach((button) => { button.onclick = actions[Number(button.dataset.sprintAction)]; });
    root.querySelector("[data-today-analytics]").onclick = () => navigate("analytics");
    root.querySelectorAll("[data-due-tag]").forEach((button) => {
      button.onclick = () => openReviewQueue({ tag: button.dataset.dueTag });
    });
    const allPapersBtn = root.querySelector("#go-papers-all");
    if (allPapersBtn) allPapersBtn.onclick = () => {
      workbenchPage.openLibrary?.();
      navigate("workbench");
    };
    const draftBtn = root.querySelector("#resume-draft-btn");
    if (draftBtn) draftBtn.onclick = () => {
      const entry = {kind:"writing", key:activeDraft.paper_key, uid:activeDraft.uid};
      experience.rememberPosition(state.exam, entry);
      navigate(prepareContinuation(entry));
    };
    root.querySelectorAll("[data-today-plugin]").forEach((btn) => {
      btn.onclick = () => navigate(`plugin:${btn.dataset.todayPlugin}`);
    });
    root.querySelectorAll(".open-paper-btn").forEach((btn) => {
      btn.onclick = () => openPaperCommand(paperByKey(btn.dataset.paper));
    });
    if (lastPaper) {
      const btn = root.querySelector("#go-practice-top");
      btn.closest(".today-continue-list").prepend(btn.closest(".today-continue-item"));
      btn.onclick = () => navigate(prepareContinuation(position));
    }
    const topPractice = root.querySelector("#go-practice-top:not(.open-paper-btn)");
    if (topPractice) topPractice.onclick = () => navigate("workbench");
  }

  function exportBackup() {
    const payload = window.VerbaSync.buildPayload(state.snapshot, state.webRecords, "");
    tools.download(JSON.stringify(payload, null, 2),
      "verba-folio-backup-" + skills.localDay() + ".json", "application/json");
    showToast("已导出本地学习档案");
  }

  function pluginHost() {
    return {
      toast: showToast,
      navigate: (page) => navigate(page),
      exam: () => state.exam,
      daysLeft: () => {
        const examDate = skills.setting(state.snapshot.vocab_study || skills.normalize({}), "exam_date");
        const left = tools.countdown(examDate, skills.localDay());
        return left && left > 0 ? left : 60;
      },
      download: (text, filename, mime) => tools.download(text, filename, mime),
      speak: (text) => collectorSpeech.speak(String(text || "").split(/[\/·]/)[0].trim()),
      hasWord: (term) => {
        const key = window.VerbaVocabCore.wordKey(String(term || "").split(/[\/·]/)[0].trim());
        return (state.snapshot.vocabulary || []).some((c) => window.VerbaVocabCore.wordKey(c.term) === key);
      },
      collectWord: (term, meaning, example, sourceTag) => {
        const cleanTerm = String(term || "").split(/[\/·]/)[0].trim();
        if (!cleanTerm) return;
        const added = window.VerbaVocabPage.addWords(state.snapshot.vocabulary, [{
          term: cleanTerm,
          meaning: String(meaning || "插件收藏词条").slice(0, 180),
          tags: [sourceTag || "插件收藏"],
          contexts: example ? [{ title: sourceTag || "扩展插件", sentence: example }] : [],
        }]);
        saveInMemoryOnFailure();
        showToast(added ? `已将「${cleanTerm}」收入个人词本` : `「${cleanTerm}」已在个人词本中，已更新释义`);
      },
      collectWords: (entries, sourceTag) => {
        const cleanRows = (entries || []).slice(0, 40).map((item) => {
          const cleanTerm = String(item.collectTerm || item.term || "").split(/[\/·(]/)[0].trim();
          if (!cleanTerm) return null;
          return {
            term: cleanTerm,
            meaning: String(item.meaning || item.detail || "插件收藏词条").slice(0, 180),
            tags: [sourceTag || "插件收藏"],
            contexts: item.example ? [{ title: sourceTag || "扩展插件", sentence: item.example }] : [],
          };
        }).filter(Boolean);
        if (!cleanRows.length) return 0;
        const added = window.VerbaVocabPage.addWords(state.snapshot.vocabulary, cleanRows);
        saveInMemoryOnFailure();
        showToast(added ? `已批量收入 ${added} 个新词条到个人词本` : `本组 ${cleanRows.length} 个词条均已在个人词本中`);
        return added;
      },
      sendToStudio: (title, prompt, starterDraft, type = "writing") => {
        if (!pluginManager.isModuleEnabled("studio")) {
          pluginManager.setModuleEnabled("studio", true);
        }
        pendingStudioTask = {
          title: String(title || "插件练习").slice(0, 80),
          prompt: String(prompt || "").slice(0, 2000),
          draft: String(starterDraft || "").slice(0, 4000),
          type: type === "translation" ? "translation" : "writing",
          exam: state.exam,
        };
        const taskTitle = pendingStudioTask.title;
        navigate("studio");
        showToast(`已将「${taskTitle}」发送到写译工坊`);
      },
    };
  }

  function openReviewQueue(filters) {
    const letter = filters.letter;
    const rows = letter ? skills.errorWords(study(), state.snapshot.vocabulary).filter((card) =>
      !card.cleared && Object.entries(card.letter_mistakes || {}).some(([pair, count]) => pair[0]?.toUpperCase() === letter && count > 0))
      : window.VerbaVocabCore.reviewQueue(state.snapshot.vocabulary, filters);
    if (!rows.length) { showToast("这个范围没有可复习的词卡。"); return; }
    vocabularyPage.library = false;
    skills.setSetting(study(), "active_book", "");
    vocabularyPage.source = null;
    vocabularyPage.practicePaper = "";
    vocabularyPage.practiceTag = "";
    navigate("vocab");
    vocabularyPage.setMode(letter ? "spelling" : "quick-flash", rows.slice(0, window.VerbaVocabCore.CHAPTER_SIZE));
  }

  async function openPaperCommand(paper) {
    pendingStudyPosition = null;
    paperChosen = true;
    state.exam = paper.exam;
    document.getElementById("exam-select").value = paper.exam;
    state.activePaperKey = paper.paper_key;
    workbenchPage.showObjectives();
    navigate("workbench");
    if (!paper.online) return true;
    try {
      await paperLibrary.loadPaper(paper.paper_key);
      return state.page === "workbench" && !workbenchPage.isLibraryOpen() && state.activePaperKey === paper.paper_key;
    } catch {
      return false;
    }
  }

  async function loadPaperCatalog() {
    if (!loadingCatalog) return;
    const rows = await paperLibrary.loadIndex();
    loadingCatalog = false;
    if (!rows.length) {
      if (state.page === "workbench") renderPage();
      return;
    }
    if (!hadStoredState && !paperChosen) {
      state.activePaperKey = rows.find((row) => row.exam === state.exam)?.paper_key || state.activePaperKey;
      saveInMemoryOnFailure();
    }
    if (["today", "workbench", "mistakes", "analytics"].includes(state.page)) renderPage();

    const known = new Set([
      ...state.webRecords.attempts, ...state.webRecords.bookmarks, ...state.webRecords.highlights,
      ...(state.snapshot.study?.wrong_book || []),
    ].map((row) => row.paper_key || row.uid?.split(":")[0]).filter((key) => paperLibrary.get(key)?.online));
    if (known.size) {
      await Promise.allSettled([...known].map((key) => paperLibrary.loadPaper(key, true)));
      if (["today", "mistakes", "analytics"].includes(state.page)) renderPage();
    }
  }

  async function openPaperQuestion(key, uid, sentence) {
    const paper = allPapers().find((item) => item.paper_key === key);
    if (!paper) { showToast("此设备没有对应试卷。"); return; }
    if (!await openPaperCommand(paper)) return;
    if (uid?.startsWith(key + ":freq:")) {
      uid = window.ExamKit.sourceUid(paperByKey(key), sentence);
      if (!uid) { showToast("已打开原卷，当前题库未能定位这句摘录。"); return; }
    }
    workbenchPage.navigateQuestion(uid);
  }

  function ambientSettings() {
    const data = state.snapshot.vocab_study || skills.normalize({});
    return [skills.setting(data, "ambient_sound"), skills.setting(data, "ambient_volume")];
  }

  function refreshAmbient() {
    const [sound, volume] = ambientSettings();
    if (ambient.playing !== "off" && ambient.playing !== sound) ambient.stop();
    if (ambient.volume !== volume) ambient.setVolume(volume);
    for (const button of document.querySelectorAll("[data-ambient]")) {
      button.classList.toggle("ambient-active", ambient.playing !== "off");
      button.title = ambient.playing === "off" ? "专注白噪音" : ambientPresets[ambient.playing];
      if (button.closest("#zen-toolbar")) button.textContent = ambient.playing === "off" ? "专注音" : button.title;
    }
    const dialog = document.getElementById("ambient-dialog");
    dialog.querySelector("#ambient-preset").value = sound;
    dialog.querySelector("#ambient-volume").value = volume;
    dialog.querySelector("#ambient-level").textContent = volume + "%";
    dialog.querySelector("#ambient-toggle").textContent = ambient.playing === "off" ? "开始播放" : "停止播放";
  }

  async function playAmbient(preset) {
    skills.setSetting(study(), "ambient_sound", preset);
    // Start the requested track directly in the activation handler.
    saveState();
    const played = await ambient.play(preset, ambientSettings()[1]);
    const status = document.getElementById("ambient-status");
    status.textContent = preset !== "off" && !played && ambient.playing === "off" ? "当前音频设备不可用。" : "";
    if (status.textContent && !document.getElementById("ambient-dialog").open) showToast(status.textContent);
    refreshAmbient();
  }

  function toggleAmbient() {
    if (ambient.playing !== "off") { ambient.stop(); refreshAmbient(); return; }
    const [sound] = ambientSettings();
    return playAmbient(sound === "off" ? "rain" : sound);
  }

  function focusSummary(data) {
    return `今日专注 ${skills.dailySummary(data, 1).focus_minutes} 分钟 · 近 14 天 ${skills.dailySummary(data, 14).focus_minutes} 分钟 · 近 30 天 ${skills.dailySummary(data, 30).focus_minutes} 分钟`;
  }

  function commandEntries() {
    const redoPending = () => {
      const rows = currentMistakes({ kind: "wrong", paper: "", query: "", pending: true });
      if (!rows.some((row) => row.options?.length)) navigate("mistakes");
      else startRedo(rows);
    };
    const columns = [...document.querySelectorAll(".nav-item")].filter((item) => !item.hidden).map((item) => ({
      title: item.querySelector("span")?.textContent.trim() || item.textContent.trim(),
      tags: item.dataset.page + (item.dataset.page === "assistant" ? " AI 助教" : item.dataset.page === "plugins" ? " plugin 扩展 商店" : ""),
      kind: item.dataset.page.startsWith("plugin:") ? "插件" : "栏目",
      run: () => navigate(item.dataset.page),
    }));
    const pluginItems = pluginManager.list().filter((p) => !p.enabled).map((p) => ({
      title: `安装插件：${p.name}`,
      tags: `${p.id} ${p.category} ${(p.tags || []).join(" ")} plugin 扩展`,
      kind: "插件库",
      run: () => navigate("plugins"),
    }));
    const action = (title, tags, run) => ({ title, tags, run, kind: "动作" });
    return [
      ...columns,
      ...pluginItems,
      action("番茄专注钟", "focus pomodoro 计时", () => focusControls.open()),
      action("切换沉浸书斋", "Zen 沉浸 专注", toggleZen),
      action("切换主题", "theme 暗色 浅色", cycleTheme),
      action("开始错题重练", "redo", redoPending),
      action("开关专注白噪音", "ambient white noise", toggleAmbient),
      action("专注白噪音音量", "ambient volume 调节", () => experience.openDialog(document.getElementById("ambient-dialog"), "#ambient-preset")),
      action("导出本地 JSON 备份", "backup export", exportBackup),
      ...Object.entries(ambientPresets).map(([preset, label]) =>
        action(preset === "off" ? "关闭专注白噪音" : label, "白噪音 " + preset, () => playAmbient(preset))),
      ...allPapers().map((paper) => ({
        title: paper.title, tags: paper.paper_key + " " + paper.exam + " 试卷", kind: "试卷", run: () => openPaperCommand(paper),
      })),
      ...[...questionLookup().values()].map((question) => ({
        title: `第 ${question.q_no} 题 · ${question.stem.slice(0, 90)}`,
        tags: `${question.paper_title} ${question.section_title || ""} ${question.uid}`,
        kind: "题目", run: () => openPaperQuestion(question.paper_key, question.uid),
      })),
      ...state.snapshot.vocabulary.map((card) => ({
        title: card.term, tags: card.meaning + " 生词", kind: "词条", run: () => {
          vocabularyPage.library = true;
          vocabularyPage.libraryQuery = card.term;
          vocabularyPage.libraryPage = 0;
          vocabularyPage.libraryPaper = "";
          vocabularyPage.libraryTag = "";
          navigate("vocab");
          document.querySelector("#vocab-library-search")?.focus({ preventScroll: true });
        },
      })),
    ];
  }

  function bindGlobalControls() {
    window.VerbaPalette.bind(commandEntries, tools.searchCommands, escapeHtml);

    const ambientDialog = document.getElementById("ambient-dialog");
    const preset = document.getElementById("ambient-preset");
    preset.innerHTML = Object.entries(ambientPresets).map(([id, name]) => `<option value="${id}">${name}</option>`).join("");
    for (const button of document.querySelectorAll("[data-ambient]")) button.onclick = () => {
      document.getElementById("ambient-status").textContent = "";
      experience.openDialog(ambientDialog, "#ambient-preset", button);
    };
    preset.onchange = () => playAmbient(preset.value);
    document.getElementById("ambient-toggle").onclick = toggleAmbient;
    document.getElementById("ambient-volume").oninput = (event) => {
      const volume = event.target.valueAsNumber;
      skills.setSetting(study(), "ambient_volume", volume);
      ambient.setVolume(volume);
      document.getElementById("ambient-level").textContent = volume + "%";
      scheduleSave();
    };
    ambientDialog.addEventListener("close", flushSave);
    refreshAmbient();
  }

  function init() {
    applyAppearance();
    bindGlobalControls();
    document.querySelector("[data-version]").textContent = "v" + window.VerbaSync.VERSION;
    experience.bindUpdates(navigator.serviceWorker, () => {
      flushSave();
      return !storageWriter.pending && !focusControls?.active() && !window.ExamRoom.active()
        && !window.ExamRoom.read() && !document.querySelector("dialog[open]") && !workbenchPage.mockPending() && !drillPending()
        && !["workbench", "studio", "mistakes"].includes(state.page);
    });
    experience.bindPrint(() => { if (state.page === "workbench") workbenchPage.preparePrint(); }, workbenchPage.finishPrint);
    window.addEventListener("online", () => { updateSyncBadge(); syncController.schedule(); });
    document.addEventListener("visibilitychange", syncController.schedule);
    document.addEventListener("visibilitychange", () => { if (document.hidden) flushSave(); });
    window.addEventListener("pagehide", flushSave);
    const storageRetry = document.querySelector("[data-storage-retry]");
    if (storageRetry) storageRetry.onclick = () => {
      try { saveState(); showToast("学习记录已保存。"); } catch { /* The error remains visible. */ }
    };
    const storageExport = document.querySelector("[data-storage-export]");
    if (storageExport) storageExport.onclick = exportBackup;
    syncController.schedule();
    window.addEventListener("offline", updateSyncBadge);
    navigator.connection?.addEventListener?.("change", updateSyncBadge);
    document.addEventListener("click", (event) => {
      if (event.target.closest("[data-zen-toggle]")) toggleZen();
    });
    document.addEventListener("change", (event) => {
      if (!event.target.matches("[data-reading-scale]")) return;
      mergeSavedProgress();
      skills.setSetting(study(), "reading_scale", event.target.value);
      saveState();
      applyAppearance();
    });
    focusControls = window.VerbaFocusTimer.bind({
      setting: (key) => skills.setting(study(), key),
      saveSettings: (values) => {
        for (const [key, value] of Object.entries(values)) skills.setSetting(study(), key, value);
        saveState();
      },
      record: (minutes) => {
        mergeSavedProgress();
        skills.record(study(), vocabularyPage.device, skills.PERSONAL_BOOK, null, false, "", { focus_minutes: minutes });
        try { saveState(); } catch (error) { showToast("专注记录暂存在当前页面：" + error.message); }
        if (state.page === "today" || state.page === "analytics") renderPage();
      },
      stopAmbient: () => { ambient.stop(); refreshAmbient(); },
      notify: showToast,
    });
    let currentDay = skills.localDay();
    const refreshDay = () => {
      const day = skills.localDay();
      if (day === currentDay) return;
      currentDay = day;
      if (state.page === "today") renderPage();
    };
    setInterval(refreshDay, 60_000);
    document.addEventListener("visibilitychange", refreshDay);
    window.addEventListener("storage", (event) => {
      window.ExamRoom.watch(event, examHost);
      if (event.key === window.VerbaSmartRound.summaryKey && state.page === "today") renderPage();
      if (event.key === STORAGE_KEY && mergeSavedProgress(event)) {
        if (state.page === "today") renderPage();
        if (state.page === "sync") window.VerbaSyncPage.refreshOverview(state);
      }
    });
    const more = document.querySelector(".mobile-tools");
    document.addEventListener("pointerdown", event => {
      if (more.open && !more.contains(event.target) && !event.target.closest("dialog")) more.open = false;
    });
    more.addEventListener("keydown", event => {
      if (event.key === "Escape" && more.open) {
        more.open = false;
        more.querySelector("summary").focus();
      }
    });
    appearance.bindTheme();
    document.querySelectorAll("[data-theme-toggle]").forEach((button) => { button.onclick = cycleTheme; });
    document.addEventListener("selectionchange", () => document.getElementById("page-root").scanSelection?.());
    document.addEventListener("pointerdown", (event) => {
      const collector = document.getElementById("workbench-collector");
      if (collector && !document.querySelector("dialog[open]") && !collector.contains(event.target)
          && !event.target.closest?.("[data-word-source], #grab-selection-btn")) {
        collector.hidden = true;
      }
    });
    updateSyncBadge();
    const examSelect = document.getElementById("exam-select");
    examSelect.value = state.exam;
    examSelect.onchange = () => setExam(examSelect.value);

    document.querySelectorAll(".nav-item").forEach((btn) => {
      btn.onclick = () => navigate(btn.dataset.page);
    });
    document.querySelectorAll(".mobile-nav-item").forEach((btn) => {
      btn.onclick = () => {
        if (btn.dataset.mobilePage === "workbench") workbenchPage.openLibrary();
        navigate(btn.dataset.mobilePage);
      };
    });
    const syncPluginSidebar = () => window.VerbaPlugins.applySidebar(pluginManager, state.page, navigate);
    pluginManager.onChange(() => {
      syncPluginSidebar();
      if (state.page === "plugins") renderPage();
    });
    syncPluginSidebar();
    pluginManager.loadBundledCatalog().then(() => {
      syncPluginSidebar();
      if (state.page === "plugins") renderPage();
    });
    document.getElementById("menu-toggle").onclick = () => {
      setSidebar(!document.getElementById("sidebar").classList.contains("open"));
    };
    const sidebarBackdrop = document.getElementById("sidebar-backdrop");
    if (sidebarBackdrop) sidebarBackdrop.onclick = () => setSidebar(false);
    const sidebarEl = document.getElementById("sidebar");
    let drawerTouchX = null, drawerTouchY = null;
    sidebarEl.addEventListener("touchstart", (e) => {
      if (!sidebarEl.classList.contains("open") || e.touches.length !== 1) return;
      drawerTouchX = e.touches[0].clientX;
      drawerTouchY = e.touches[0].clientY;
    }, { passive: true });
    sidebarEl.addEventListener("touchend", (e) => {
      if (drawerTouchX === null || !sidebarEl.classList.contains("open")) return;
      const t = e.changedTouches[0];
      const dx = t.clientX - drawerTouchX;
      const dy = Math.abs(t.clientY - drawerTouchY);
      drawerTouchX = drawerTouchY = null;
      if (dx < -48 && dy < 60) setSidebar(false);
    }, { passive: true });
    const COLLAPSE_KEY = "verba_folio_sidebar_collapsed_v1";
    const collapseBtn = document.getElementById("sidebar-collapse-btn");
    const expandBtn = document.getElementById("sidebar-expand-btn");
    const applySidebarCollapsed = (collapsed) => {
      document.documentElement.toggleAttribute("data-sidebar-collapsed", collapsed);
      if (collapseBtn) collapseBtn.setAttribute("aria-expanded", String(!collapsed));
      if (expandBtn) expandBtn.hidden = !collapsed;
      try { localStorage.setItem(COLLAPSE_KEY, collapsed ? "1" : "0"); } catch {}
    };
    if (collapseBtn && expandBtn) {
      let initialCollapsed = false;
      try { initialCollapsed = localStorage.getItem(COLLAPSE_KEY) === "1"; } catch {}
      applySidebarCollapsed(initialCollapsed);
      collapseBtn.onclick = () => applySidebarCollapsed(true);
      expandBtn.onclick = () => applySidebarCollapsed(false);
    }
    window.__verbaToggleTheme = () => {
      appearance.toggleResolvedTheme(hadStoredState || !coverAccount());
    };
    document.querySelectorAll(".brand-home, .folio-brand").forEach((link) => {
      link.addEventListener("click", (event) => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
        event.preventDefault();
        goHome();
      });
    });

    document.getElementById("sidebar-account").onclick = openAccount;
    for (const button of document.querySelectorAll("[data-quick-sync]")) button.onclick = () => {
      if (button.id === "quick-sync-btn" && !button.hasAttribute("data-backup")) {
        if (coverAccount()) return goHome();
        return ["sync", "login"].includes(state.page) ? goBack("today") : openAccount();
      }
      if (state.page !== "sync") navigate("sync");
      if (syncController.verba.status) document.getElementById("vf-cloud").open = true;
      else if (navigator.onLine && window.VerbaSync.cloudTarget(window.VerbaSync.cloudConfig(state.cloud))) {
        document.getElementById("cloud-sync-btn")?.click();
      }
    };
    document.getElementById("open-guide-btn").onclick = () => openWelcomeGuide();
    document.getElementById("open-sync-help-btn").onclick = () => openSyncHelp("overview");
    const shortcuts = document.getElementById("shortcuts");
    document.getElementById("open-shortcuts-btn").onclick = () => {
      const sidebar = document.getElementById("sidebar");
      if (sidebar.classList.contains("open")) {
        setSidebar(false);
        document.getElementById("menu-toggle").focus({ preventScroll: true });
      }
      experience.openDialog(shortcuts, "button");
    };
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !event.isComposing && !event.defaultPrevented && !document.querySelector("dialog[open]")) {
        if (document.getElementById("sidebar").classList.contains("open")) {
          event.preventDefault();
          setSidebar(false);
          return;
        }
        const collector = document.getElementById("workbench-collector");
        if (collector && !collector.hidden) collector.hidden = true;
      }
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && event.code === "KeyZ"
          && !event.defaultPrevented && !event.isComposing && !document.querySelector("dialog[open]")
          && !event.target.closest?.("input, textarea, select, [contenteditable]")) {
        event.preventDefault();
        if (!event.repeat) toggleZen();
        return;
      }
      if (event.key !== "?" || event.defaultPrevented || event.repeat || event.isComposing ||
          event.ctrlKey || event.altKey || event.metaKey || document.querySelector("dialog[open]") ||
          event.target.closest?.("input, textarea, select, [contenteditable]") || event.target.isContentEditable) return;
      event.preventDefault();
      experience.openDialog(shortcuts, "button");
    });

    const requestedPage = requestedRoute(window.location);
    const resuming = window.ExamRoom.read();
    const entry = !resuming && requestedPage === "resume" && continueTarget();
    if (entry) state.page = prepareContinuation(entry);
    if (resuming) document.body.setAttribute("data-in-exam","");
    const restoredReload = !entry && restoreReloadState(state.page);
    if (hadStoredState || state.page !== "login" || resuming) {
      studyAssetsBooted = true;
      loadStarterVocab().then((added) => {
        if (added && state.page === "today") renderPage();
        if (added && state.page === "vocab") vocabularyPage.refreshPersonal();
      });
    }
    navigate(state.page);
    if (restoredReload) restoreReloadScroll(state.page);
    if (hadStoredState || state.page !== "login" || resuming) {
      loadPaperCatalog().then(() => {
        if (window.ExamRoom.read()) fullExam();
        else if (resuming) { document.body.removeAttribute("data-in-exam"); renderPage(); }
      });
    }
    if (window.VerbaGuide) {
      if (!hadStoredState && !requestedPage && !resuming) {
        openWelcomeGuide();
      } else if (!hadStoredState && requestedPage && state.page !== "login") {
        state.onboardingVersion = window.VerbaGuide.GUIDE_VERSION;
        saveInMemoryOnFailure();
      } else if (hadStoredState && Number(state.onboardingVersion || 0) < window.VerbaGuide.GUIDE_VERSION) {
        state.onboardingVersion = window.VerbaGuide.GUIDE_VERSION;
        saveInMemoryOnFailure();
      }
    }
  }

  init();
})();
