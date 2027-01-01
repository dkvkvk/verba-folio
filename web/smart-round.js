// The round is a local view over ordinary SRS, answer and composition records.
(function (root) {
  "use strict";

  const core = root.VerbaVocabCore, scores = root.VerbaVocabStudy, tools = root.VerbaStudyTools;
  const limits = { 10: [5, 2], 15: [10, 3], 20: [15, 4] };
  const summaryKey = "verba-folio-last-smart-round";
  const playable = q => q.answer && q.options?.some(option => option[0] === q.answer);
  const draw = (rows, random) => rows[Math.floor(random() * rows.length)];

  function chooseMistakes(mistakes, records, native, count) {
    const rows = tools.selectDrill(mistakes.filter(row => !row.resolved && playable(row)), records, native,
      { order: "久未复习优先", count: Infinity, includeUnanswered: true });
    const pending = new Set(rows.map(row => row.uid));
    const [cause] = root.VerbaMistakeTags.top(records, tag => pending.has(tag.uid));
    if (cause) {
      const matches = row => Number(records.mistakeTags[row.uid]?.tags.includes(cause.id) || false);
      // Stable sort keeps the oldest review first within each group.
      rows.sort((a, b) => matches(b) - matches(a));
    }
    return { errors: rows.slice(0, count), cause };
  }

  function material(paper, row) {
    if (row.section === "listening") return { text: paper.transcript, images: [] };
    const part = paper.sections?.find(s => s.id === row.section_id);
    if (!part) return { text: paper.passage, images: [] };
    return {
      text: part.passages.map(([start, end, , visible]) => paper.passage.slice(start, visible ?? end)).join("\n\n"),
      images: part.passages.flatMap(([, , images]) => images || []),
    };
  }

  function chooseMain(papers, exam, records, errors, random) {
    const drafts = records.compositions.filter(row => !row.deleted && row.draft.trim() && !row.completed_at && row.selfScore == null)
      .sort((a, b) => b.updated_at - a.updated_at);
    const draft = drafts.find(row => row.exam === exam || papers.some(p => p.paper_key === row.paper_key && p.exam === exam)) || drafts[0];
    if (draft) return { draft };

    const answered = new Map();
    for (const a of records.attempts) if (a.chosen) {
      answered.set(a.uid, Math.max(answered.get(a.uid) || 0, a.submitted_at || 0));
    }
    const partial = [], fresh = [], repeat = [];
    for (const paper of papers) {
      if (paper.exam !== exam || !paper.passage) continue;
      const sections = new Map();
      for (const q of paper.questions) {
        if (!playable(q) || !(q.section || paper.section || "").startsWith("reading")) continue;
        const key = q.section_id || q.section;
        if (!sections.has(key)) sections.set(key, []);
        sections.get(key).push({ ...q, paper_key: paper.paper_key });
      }
      for (const rows of sections.values()) {
        const remaining = rows.filter(q => !answered.has(q.uid));
        if (remaining.length && remaining.length < rows.length) {
          const last = Math.max(...rows.map(q => answered.get(q.uid) || 0));
          partial.push({ rows: remaining, last, resume: true });
        } else if (remaining.length) fresh.push({ rows });
        else repeat.push({ rows });
      }
    }
    if (partial.length) return partial.sort((a, b) => b.last - a.last)[0];
    if (fresh.length) return draw(fresh, random);
    const reviewed = new Set(errors.map(q => q.uid));
    const other = repeat.filter(group => group.rows.every(q => !reviewed.has(q.uid)));
    return draw(other.length ? other : repeat, random);
  }

  function plan({ minutes, exam, due, chunks = [], mistakes, records, native, papers, known = [] }, random = Math.random) {
    if (!Object.hasOwn(limits, minutes)) throw new RangeError("请选择 10、15 或 20 分钟。");
    const [wordLimit, mistakeLimit] = limits[minutes];
    const words = due.slice(0, wordLimit);
    if (!words.length) {
      const seen = new Set(known.map(core.wordKey));
      const pool = chunks.filter(item => {
        const key = core.wordKey(item.expr);
        if (item.kind !== "polysemy" || !item.exams.includes(exam) || seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      while (pool.length && words.length < wordLimit) {
        const [item] = pool.splice(Math.floor(random() * pool.length), 1);
        words.push({ term: item.expr, meaning: item.examMeaning, example: item.example });
      }
    }
    const { errors, cause } = chooseMistakes(mistakes, records, native, mistakeLimit);
    return { words, polysemy: !due.length, errors, cause, main: chooseMain(papers, exam, records, errors, random) };
  }

  function summary({ elapsed, words, correct, answered }) {
    const time = root.VerbaWorkbenchReading.elapsedLabel(elapsed);
    const accuracy = answered ? Math.round(100 * correct / answered) + "%（" + correct + "/" + answered + "）" : "—";
    return `用时 ${time} · 温故 ${words} 词 · 客观题正确率 ${accuracy}`;
  }

  function lastRound(day = scores.localDay()) {
    try {
      const last = JSON.parse(localStorage.getItem(summaryKey));
      if (last?.day === day) return last;
    } catch { /* Local storage may be unavailable. */ }
    return null;
  }

  // Keep the cursor per tab and exam. Study records remain the only source of
  // the answers, prompts and draft text. The cursor never enters a backup.
  const cursorKey = exam => "verba-folio-round-cursor:" + exam;
  function clearCursor(exam) {
    try { sessionStorage.removeItem(cursorKey(exam)); } catch {}
  }
  function readCursor(exam) {
    try {
      const saved = JSON.parse(sessionStorage.getItem(cursorKey(exam)));
      if (!saved) return null;
      const { minutes, words, errors, reading, result } = saved;
      const [wordLimit, errorLimit] = limits[minutes];
      const position = result.answered - (saved.choice ? 1 : 0);
      if (saved.day === scores.localDay() && Number.isInteger(minutes) &&
          Array.isArray(words) && words.length <= wordLimit && words.every(key => typeof key === "string") &&
          Array.isArray(errors) && errors.length <= errorLimit && Array.isArray(reading) &&
          [...errors, ...reading].every(q => typeof q?.uid === "string" && typeof q.paper_key === "string") &&
          [result.words, result.answered, result.correct].every(v => Number.isInteger(v) && v >= 0) &&
          result.words <= words.length && result.correct <= result.answered &&
          (!saved.choice || /^[A-Z]$/.test(saved.choice)) && position >= 0 &&
          (reading.length ? position < errors.length + reading.length : position <= errors.length) &&
          Number.isFinite(result.elapsed) && result.elapsed >= 0) return saved;
    } catch { /* Storage is optional on locked-down devices. */ }
    clearCursor(exam);
    return null;
  }

  function outline({ words, polysemy, errors, cause, main }) {
    const ref = ({ paper_key, uid }) => ({ paper_key, uid });
    return {
      words: words.map(w => core.wordKey(w.term)), polysemy, cause: cause?.id,
      errors: errors.map(ref), reading: main?.rows?.map(ref) || [],
      draft: main?.draft && ref(main.draft), resume: main?.resume,
    };
  }

  async function restorePlan(saved, api, chunks) {
    const refs = [...saved.errors, ...saved.reading];
    const keys = new Set(refs.map(q => q.paper_key));
    if (keys.size && [...keys].some(key => !api.allPapers().some(p => p.paper_key === key && p.questions.length))) {
      await api.paperLibrary.loadIndex();
      await Promise.all([...keys].filter(key => api.paperLibrary.get(key)?.online).map(key => api.paperLibrary.loadPaper(key)));
    }
    const papers = new Map(api.allPapers().map(p => [p.paper_key, p]));
    const lookup = ({ paper_key, uid }) => {
      const q = papers.get(paper_key)?.questions.find(item => item.uid === uid);
      return q && playable(q) ? { ...q, paper_key } : null;
    };
    const cards = new Map();
    if (saved.polysemy) {
      for (const item of chunks) {
        const key = core.wordKey(item.expr);
        if (item.kind === "polysemy" && item.exams.includes(api.state.exam) && !cards.has(key)) {
          cards.set(key, { term: item.expr, meaning: item.examMeaning, example: item.example });
        }
      }
    } else {
      for (const card of api.state.snapshot.vocabulary) cards.set(core.wordKey(card.term), card);
    }
    const words = saved.words.map(key => cards.get(key));
    const errors = saved.errors.map(lookup), rows = saved.reading.map(lookup);
    if (saved.choice && ![...errors, ...rows][saved.result.answered - 1]?.options.some(opt => opt[0] === saved.choice)) return null;
    const draft = saved.draft && api.state.webRecords.compositions.find(row =>
      row.uid === saved.draft.uid && row.paper_key === saved.draft.paper_key && !row.deleted && !row.completed_at && row.selfScore == null);
    if (words.slice(saved.result.words).includes(undefined) || errors.includes(null) || rows.includes(null) ||
        (saved.draft && !draft)) return null;
    const cause = root.VerbaMistakeTags.distribution(api.state.webRecords).find(row => row.id === saved.cause);
    return { words, polysemy: saved.polysemy, errors, cause, main: draft ? { draft } :
      rows.length ? { rows, resume: saved.resume } : null };
  }

  function mount(host, api) {
    const saved = readCursor(api.state.exam);
    const last = lastRound();
    host.innerHTML = `<div><h2 class="card-title">今日智能一轮</h2>
      <div class="muted">选时长开始 · 温故词卡 → 攻克错题 → 写译或阅读</div>
      <strong data-round-status></strong></div>
      <div class="round-times">${Object.entries(limits).map(([minutes, [words, mistakes]]) =>
        `<button type="button" class="btn-secondary" data-round-minutes="${minutes}">
          <b>${minutes} 分钟</b><small>至多 ${words} 词 · ${mistakes} 错题</small></button>`).join("")}</div>`;
    if (saved) {
      host.querySelector(".muted").textContent = `已温故 ${saved.result.words} 词 · 已答 ${saved.result.answered} 题`;
      host.querySelector(".round-times").outerHTML = `<div class="round-resume row">
        <button type="button" class="btn-primary" data-round-minutes="${saved.minutes}">继续本轮 · ${saved.minutes} 分钟</button>
        <button type="button" class="btn-quiet" data-end-round>结束本轮</button></div>`;
      host.querySelector("[data-end-round]").onclick = () => {
        clearCursor(api.state.exam);
        mount(host, api);
        host.querySelector(`[data-round-minutes="${saved.minutes}"]`).focus();
      };
    } else if (last) host.querySelector("[data-round-status]").textContent = "本轮已完成 · " + summary(last);
    for (const button of host.querySelectorAll("[data-round-minutes]")) {
      button.onclick = () => {
        if (!api.reviewAllowed()) return api.showToast("请先结束当前模考或小测。");
        openRound(button, api, saved);
      };
    }
  }

  async function openRound(trigger, api, saved) {
    const { state, escapeHtml: esc, mergeSavedProgress, saveState } = api;
    const minutes = Number(trigger.dataset.roundMinutes), exam = state.exam;
    const dialog = document.createElement("dialog");
    dialog.className = "quick-dialog smart-round";
    dialog.setAttribute("aria-label", "今日智能一轮");
    dialog.innerHTML = `<header class="row space-between"><strong>今日智能一轮 · ${minutes} 分钟</strong>
      <div class="row round-actions"><button class="btn-quiet" type="button" data-pause hidden>稍后继续</button>
        <button class="btn-quiet" type="button" data-end-round>结束本轮</button></div></header>
      <div role="status" class="muted">正在安排本轮练习…</div><article></article>`;
    const exit = dialog.querySelector("[data-end-round]"), status = dialog.querySelector("[role=status]");
    const pause = dialog.querySelector("[data-pause]");
    pause.onclick = () => dialog.close();
    const body = dialog.querySelector("article");
    const find = selector => body.querySelector(selector);
    exit.onclick = () => { clearCursor(exam); dialog.close(); };
    dialog.addEventListener("close", () => {
      dialog.remove();
      api.flushSave();
      if (state.page === "today") api.renderPage();
    }, { once: true });
    document.body.append(dialog);
    root.VerbaExperience.openDialog(dialog, "[data-end-round]", trigger,
      () => document.querySelector(`[data-round-minutes="${minutes}"]`));
    api.holdDialog(dialog);

    mergeSavedProgress();
    const due = core.reviewQueue(state.snapshot.vocabulary);
    const chunks = (saved ? saved.polysemy && saved.result.words < saved.words.length : !due.length) ?
      await root.VerbaCollocations.load().then(db => db.items).catch(() => []) : [];
    if (!dialog.open) return;
    let restored;
    if (saved) {
      try { restored = await restorePlan(saved, api, chunks); } catch { /* Retry when materials are available. */ }
      if (!dialog.open) return;
      if (!restored) {
        status.textContent = "原来的题目、词卡或草稿暂不可用。已保存的学习记录不受影响。";
        const back = document.createElement("button");
        back.className = "btn-primary";
        back.textContent = "返回日课，稍后继续";
        back.onclick = () => dialog.close();
        body.append(back);
        return;
      }
    }
    const papers = api.allPapers();
    const mistakes = api.currentMistakes({ pending: true, kind: "wrong" });
    const planned = restored || plan({
      minutes, exam: state.exam, due, chunks, mistakes, papers, records: state.webRecords, native: state.snapshot.study,
      known: [...state.snapshot.vocabulary.map(card => card.term),
        ...(state.snapshot.vocab_study?.book_progress?.polysemy?.learned || [])],
    });
    const { words, polysemy, errors, cause, main } = planned;
    const byKey = new Map(papers.map(p => [p.paper_key, p]));
    const start = performance.now();
    const elapsed = () => (saved?.result.elapsed || 0) + (performance.now() - start);
    const result = saved ? { ...saved.result } : { words: 0, answered: 0, correct: 0 };
    const cursor = saved || { ...outline(planned), minutes, day: scores.localDay() };
    const steps = [words.length && 1, errors.length && 2, 3].filter(Boolean);
    let storageWarning = false;
    function checkpoint() {
      try {
        sessionStorage.setItem(cursorKey(exam), JSON.stringify({ ...cursor, result: { ...result, elapsed: elapsed() } }));
        pause.hidden = false;
      } catch {
        clearCursor(exam);
        pause.hidden = true;
        if (!storageWarning) api.showToast("此窗口无法保存本轮位置，请在本页完成练习。");
        storageWarning = true;
      }
    }
    const skipped = [];
    if (!saved && !words.length) skipped.push("暂无可温故的到期词或新词义，本轮已跳过词卡。");
    if (!saved && !errors.length) skipped.push(mistakes.length ? "待练错题缺少本地原卷，已跳过小练。" : "暂无待攻克错题，已跳过小练。");

    function show(step, title, html) {
      status.textContent = step ? `第 ${steps.indexOf(step) + 1} / ${steps.length} 步` : "本轮已完成";
      body.innerHTML = `<h2 class="card-title" tabindex="-1">${esc(title)}</h2>${html}`;
      if (skipped.length) body.insertAdjacentHTML("afterbegin", `<p class="muted">${skipped.splice(0).join(" ")}</p>`);
      dialog.scrollTop = 0;
      find("h2").focus({ preventScroll: true });
    }

    function continueTo(next, caption = "继续下一项") {
      const button = document.createElement("button");
      button.className = "btn-primary";
      button.textContent = caption;
      button.onclick = next;
      body.append(button);
      button.focus();
    }

    function finish() {
      clearCursor(exam);
      result.elapsed = elapsed();
      result.day = scores.localDay();
      show(0, "本轮小结", `<p>${summary(result)}</p>`);
      try { localStorage.setItem(summaryKey, JSON.stringify(result)); }
      catch { body.insertAdjacentHTML("beforeend", "<p>本机存储不可用，小结仅在此显示。</p>"); }
      exit.hidden = pause.hidden = true;
      continueTo(() => dialog.close(), "返回今日日课");
    }

    function word() {
      const card = words[result.words];
      show(1, `${polysemy ? "熟词僻义" : "到期词卡"} · ${result.words + 1} / ${words.length}`,
        `<button class="btn-secondary round-flip"><b>${esc(card.term)}</b><span>翻看释义</span></button>
         <div class="row round-grades" hidden>
          <button class="btn-primary" data-grade="known">认识</button>
          <button class="btn-secondary" data-grade="fuzzy">模糊</button>
          <button class="btn-secondary" data-grade="forgot">忘记</button></div>`);
      const flip = find(".round-flip");
      if (result.words && !storageWarning) pause.hidden = false;
      flip.onclick = () => {
        const example = polysemy ? card.example : card.contexts?.[0]?.sentence;
        flip.disabled = true;
        flip.querySelector("span").textContent = card.meaning || "暂无释义";
        if (example) flip.insertAdjacentHTML("beforeend", `<p>${esc(example)}</p>`);
        find(".round-grades").hidden = false;
        for (const button of body.querySelectorAll("[data-grade]")) button.onclick = () => {
          mergeSavedProgress();
          api.rateWord(card, button.dataset.grade, polysemy);
          saveState();
          result.words++;
          checkpoint();
          if (result.words < words.length) return word();
          show(1, `已温故 ${result.words} 词`, `<p>下一项 · ${errors.length ? "攻克错题" : mainLabel()}</p>`);
          continueTo(afterWords);
        };
        find("[data-grade]").focus();
      };
      flip.focus({ preventScroll: true });
    }

    function questions(rows, index, retry, previous = "") {
      const row = rows[index], paper = byKey.get(row.paper_key);
      const { text, images } = material(paper, row);
      const label = retry ? "攻克错题" : mainLabel();
      const tip = retry && cause ? `高频错因 · ${cause.label}　${cause.tip}` : "";
      show(retry ? 2 : 3, `${label} · ${index + 1} / ${rows.length}`,
        `${tip ? `<p class="muted">${esc(tip)}</p>` : ""}
        <strong>${esc(paper.title)} · 第 ${esc(row.q_no)} 题</strong>
        ${text || images.length ? `<details ${retry ? "" : "open"}><summary>${row.section === "listening" ? "听力原文" : "本篇原文"}</summary>
          <div class="round-passage">${esc(text)}${root.VerbaWebContent.imagesMarkup(images, esc)}</div></details>` : ""}
        <p>${esc(row.stem)}</p>
        ${row.options.map(option => `<button class="option-btn" data-answer="${esc(option[0])}">${esc(option)}</button>`).join("")}`);
      const choices = body.querySelectorAll("[data-answer]");
      function answer(button, restoring) {
        const chosen = button.dataset.answer, right = chosen === row.answer;
        const last = index + 1 === rows.length;
        for (const choice of choices) {
          choice.disabled = true;
          if (choice.dataset.answer === row.answer) choice.classList.add("correct");
          else if (choice === button) choice.classList.add("wrong");
        }
        if (!restoring) {
          mergeSavedProgress();
          api.recordAnswer(row, chosen, !retry && last);
          if (retry) api.setMastery(row.uid, right);
          result.answered++;
          if (right) result.correct++;
          saveState();
          cursor.choice = chosen;
          checkpoint();
        }
        body.insertAdjacentHTML("beforeend", `<p role="status">${right ? "回答正确" : "回答有误 · 正确答案 " + esc(row.answer)}</p>
          ${row.explanation ? `<details><summary>查看解析</summary><p>${esc(row.explanation)}</p></details>` : ""}`);
        if (!right) api.mountMistakeTags(body, row.uid);
        if (!last) continueTo(() => questions(rows, index + 1, retry), "下一题");
        else if (retry) continueTo(practice);
        else continueTo(finish, "查看本轮小结");
      }
      const choice = Array.from(choices).find(button => button.dataset.answer === previous);
      if (choice) answer(choice, true);
      else {
        cursor.choice = "";
        checkpoint();
        for (const button of choices) button.onclick = () => answer(button, false);
      }
    }

    async function write(draft) {
      cursor.choice = "";
      checkpoint();
      let task = byKey.get(draft.paper_key)?.tasks?.find(t => t.uid === draft.uid);
      if (!task && !draft.customPrompt) {
        status.textContent = "正在读取写译题目…";
        body.replaceChildren();
        try {
          const tasks = await fetch("./writing-tasks.json").then(response => response.json());
          task = tasks.find(t => t.paper_key === draft.paper_key && t.uid === draft.uid);
        } catch { /* A synced draft can still be edited without the original paper. */ }
        if (!dialog.open) return;
      }
      show(3, mainLabel(), `<div class="round-passage">${esc(draft.customPrompt || task?.prompt || "本机暂无原题，可继续编辑已同步的草稿。")}
          ${root.VerbaWebContent.imagesMarkup(task?.images, esc)}</div>
        <label>我的习作<textarea class="textarea-control" rows="7"></textarea></label>
        <p class="muted" role="status">修改会自动保存</p><button class="btn-primary">完成练习</button>`);
      const editor = find("textarea"), complete = find("button");
      let previous = editor.value = draft.draft;
      function update(patch, deferred) {
        const saved = api.updateDraft(draft, patch, { expectedDraft: previous, deferred });
        if (!saved) {
          find("[role=status]").textContent = "另一处已更新草稿。请复制当前文字，结束本轮后重新打开。";
          complete.disabled = true;
        }
        return saved;
      }
      editor.oninput = () => {
        if (!update({ draft: editor.value, ai_feedback: "" }, true)) return;
        previous = editor.value;
        complete.disabled = !previous.trim();
      };
      complete.onclick = () => {
        if (update({ completed_at: Date.now() / 1000 }, false)) finish();
      };
    }

    function mainLabel() {
      if (main?.draft) return main.draft.type === "translation" ? "续写译稿" : "续写作文";
      return main?.resume ? "继续阅读" : "推荐阅读";
    }
    function practice() {
      if (!main) {
        const samples = root.VERBA_SAMPLE_PAPERS;
        const sample = samples.find(row => row.paper_key === cursor.sampleKey) || draw(samples, Math.random);
        cursor.sampleKey = sample.paper_key;
        cursor.choice = "";
        checkpoint();
        show(3, "离线推荐阅读", `<h3>${esc(sample.title)}</h3><div class="round-passage">${esc(sample.passage)}</div>`);
        continueTo(finish, "完成阅读");
        return;
      }
      if (main.draft) return write(main.draft);
      questions(main.rows, 0, false);
    }
    function afterWords() {
      if (errors.length) questions(errors, 0, true);
      else practice();
    }
    if (result.words < words.length) word();
    else {
      // When paused on feedback, show it again without recording a second attempt.
      const position = result.answered - (cursor.choice ? 1 : 0);
      if (position < errors.length) questions(errors, position, true, cursor.choice);
      else if (main?.rows) questions(main.rows, position - errors.length, false, cursor.choice);
      else practice();
    }
  }

  root.VerbaSmartRound = { plan, summary, mount, summaryKey, lastRound };
})(globalThis);
