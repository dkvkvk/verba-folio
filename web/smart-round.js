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
    const draft = records.compositions.filter(row => row.draft.trim() && !row.completed_at && row.selfScore == null)
      .sort((a, b) => b.updated_at - a.updated_at)[0];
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

  function mount(host, api) {
    const last = lastRound();
    host.innerHTML = `<div><h2 class="card-title">今日智能一轮</h2>
      <div class="muted">选时长开始 · 温故词卡 → 攻克错题 → 写译或阅读</div>
      <strong data-round-status></strong></div>
      <div class="round-times">${Object.entries(limits).map(([minutes, [words, mistakes]]) =>
        `<button type="button" class="btn-secondary" data-round-minutes="${minutes}">
          <b>${minutes} 分钟</b><small>至多 ${words} 词 · ${mistakes} 错题</small></button>`).join("")}</div>`;
    if (last) host.querySelector("[data-round-status]").textContent = "今日已完成 · " + summary(last);
    for (const button of host.querySelectorAll("button")) {
      button.onclick = () => {
        if (!api.reviewAllowed()) return api.showToast("请先结束当前模考或小测。");
        openRound(button, api);
      };
    }
  }

  async function openRound(trigger, api) {
    const { state, escapeHtml: esc, mergeSavedProgress, saveState } = api;
    const minutes = Number(trigger.dataset.roundMinutes);
    const dialog = document.createElement("dialog");
    dialog.className = "quick-dialog smart-round";
    dialog.setAttribute("aria-label", "今日智能一轮");
    dialog.innerHTML = `<header class="row space-between"><strong>今日智能一轮 · ${minutes} 分钟</strong>
      <button class="btn-quiet" type="button">结束本轮</button></header>
      <div role="status" class="muted">正在安排本轮练习…</div><article></article>`;
    const exit = dialog.querySelector("button"), status = dialog.querySelector("[role=status]");
    const body = dialog.querySelector("article");
    const find = selector => body.querySelector(selector);
    exit.onclick = () => dialog.close();
    dialog.addEventListener("close", () => {
      dialog.remove();
      api.flushSave();
      if (state.page === "today") api.renderPage();
    }, { once: true });
    document.body.append(dialog);
    root.VerbaExperience.openDialog(dialog, "button", trigger,
      () => document.querySelector(`[data-round-minutes="${minutes}"]`));

    mergeSavedProgress();
    const due = core.reviewQueue(state.snapshot.vocabulary);
    const chunks = due.length ? [] : await root.VerbaCollocations.load().then(db => db.items).catch(() => []);
    if (!dialog.open) return;
    const papers = api.allPapers();
    const mistakes = api.currentMistakes({ pending: true, kind: "wrong" });
    const { words, polysemy, errors, cause, main } = plan({
      minutes, exam: state.exam, due, chunks, mistakes, papers, records: state.webRecords, native: state.snapshot.study,
      known: [...state.snapshot.vocabulary.map(card => card.term),
        ...(state.snapshot.vocab_study?.book_progress?.polysemy?.learned || [])],
    });
    const byKey = new Map(papers.map(p => [p.paper_key, p]));
    const start = performance.now();
    const result = { words: 0, answered: 0, correct: 0 };
    const skipped = [];
    if (!words.length) skipped.push("暂无可温故的到期词或新词义，本轮已跳过词卡。");
    if (!errors.length) skipped.push(mistakes.length ? "待练错题缺少本地原卷，已跳过小练。" : "暂无待攻克错题，已跳过小练。");

    function show(step, title, html) {
      status.textContent = step ? `第 ${step} / 3 步` : "今日已完成";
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
      result.elapsed = performance.now() - start;
      result.day = scores.localDay();
      show(0, "本轮小结", `<p>${summary(result)}</p>`);
      try { localStorage.setItem(summaryKey, JSON.stringify(result)); }
      catch { body.insertAdjacentHTML("beforeend", "<p>本机存储不可用，小结仅在此显示。</p>"); }
      exit.hidden = true;
      continueTo(() => dialog.close(), "返回今日日课");
    }

    function word() {
      const card = words[result.words];
      show(1, `${polysemy ? "熟词僻义" : "到期词卡"} · ${result.words + 1} / ${words.length}`,
        `<button class="btn-secondary round-flip"><b>${esc(card.term)}</b>翻看释义</button>`);
      const flip = find(".round-flip");
      flip.onclick = () => {
        const example = polysemy ? card.example : card.contexts?.[0]?.sentence;
        flip.disabled = true;
        flip.innerHTML = `<b>${esc(card.term)}</b>${esc(card.meaning || "暂无释义")}${example ? `<p>${esc(example)}</p>` : ""}`;
        body.insertAdjacentHTML("beforeend", `<div class="row">
          <button class="btn-primary" data-grade="known">认识</button>
          <button class="btn-secondary" data-grade="fuzzy">模糊</button>
          <button class="btn-secondary" data-grade="forgot">忘记</button></div>`);
        for (const button of body.querySelectorAll("[data-grade]")) button.onclick = () => {
          mergeSavedProgress();
          api.rateWord(card, button.dataset.grade, polysemy);
          saveState();
          if (++result.words < words.length) return word();
          show(1, `已温故 ${result.words} 词`, `<p>下一项 · ${errors.length ? "攻克错题" : mainLabel()}</p>`);
          continueTo(afterWords);
        };
        find("[data-grade]").focus();
      };
      flip.focus({ preventScroll: true });
    }

    function questions(rows, index, retry) {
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
      for (const button of choices) button.onclick = () => {
        const chosen = button.dataset.answer, right = chosen === row.answer;
        const last = index + 1 === rows.length;
        for (const choice of choices) {
          choice.disabled = true;
          if (choice.dataset.answer === row.answer) choice.classList.add("correct");
          else if (choice === button) choice.classList.add("wrong");
        }
        mergeSavedProgress();
        api.recordAnswer(row, chosen, !retry && last);
        if (retry) api.setMastery(row.uid, right);
        result.answered++;
        if (right) result.correct++;
        saveState();
        body.insertAdjacentHTML("beforeend", `<p role="status">${right ? "回答正确" : "回答有误 · 正确答案 " + esc(row.answer)}</p>
          ${row.explanation ? `<details><summary>查看解析</summary><p>${esc(row.explanation)}</p></details>` : ""}`);
        if (!right) api.mountMistakeTags(body, row.uid);
        if (!last) continueTo(() => questions(rows, index + 1, retry), "下一题");
        else if (retry) continueTo(practice);
        else continueTo(finish, "查看本轮小结");
      };
    }

    async function write(draft) {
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
        const sample = draw(root.VERBA_SAMPLE_PAPERS, Math.random);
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
    if (words.length) word();
    else afterWords();
  }

  root.VerbaSmartRound = { plan, summary, mount, summaryKey, lastRound };
})(globalThis);
