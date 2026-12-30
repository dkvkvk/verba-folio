// Answer records, targeted retries, and the reading phrasebook.
(function (root) {
  "use strict";

  function create({ state, mountVideo, mountMistakeTags, reviewAllowed = () => true, tools, allPapers, paperByKey, questionLookup, showToast, saveState, navigate,
                    renderPage, escapeHtml, questionAiButtons, bindQuestionAI, openHighlight, openQuestion, openLibrary }) {
    let mistakesTab = "mistakes";
    const phraseFilters = { color: "", paper: "", query: "" };
    let redo = null;
    const mistakeFilters = { kind: "all", paper: "", query: "", pending: true, bound: false };

    function setMastery(uid, resolved) {
      const sync = window.VerbaSync;
      const previous = state.webRecords.mastery.find((row) => row.uid === uid);
      const native = state.snapshot.study?.wrong_book?.find((row) => row.uid === uid);
      const prior = Math.max(previous?.updated_at || 0, tools.activityTime(native?.updated_at || native?.last_wrong_at) / 1000 || 0);
      const updated_at = Math.max(Date.now() / 1000, prior + 0.001);
      state.webRecords.mastery = sync.mergeMastery(state.webRecords.mastery, [{ uid, resolved, updated_at }]);
    }

    function recordAnswer(row, chosen, roundFinished = false, simulation = "") {
      state.webRecords.attempts.push({ uid: row.uid, paper_key: row.paper_key, q_no: row.q_no,
        ...(row.section_id ? { section_id: row.section_id } : {}),
        chosen, answer: row.answer, is_correct: Number(chosen === row.answer), submitted_at: Date.now() / 1000,
        ...(simulation ? { sim_id:simulation } : {}),
        ...(roundFinished && (chosen || simulation) ? { round_finished: true } : {}) });
      const explicit = state.webRecords.mastery.find((entry) => entry.uid === row.uid);
      const resolved = explicit?.resolved ?? state.snapshot.study?.wrong_book?.find((entry) => entry.uid === row.uid)?.resolved;
      if (chosen !== row.answer && resolved) {
        setMastery(row.uid, false);
      }
    }

    function currentMistakes(filters = mistakeFilters) {
      const native = state.snapshot.study?.wrong_book || [];
      const fromNative = native.map((row) => ({
        uid: row.uid, resolved: Boolean(row.resolved), updated_at: (tools.activityTime(row.updated_at || row.last_wrong_at) || 0) / 1000,
      }));
      const records = {
        ...state.webRecords,
        mastery: window.VerbaSync.mergeMastery(state.webRecords.mastery, fromNative),
      };
      const rows = tools.mistakeRows(records, questionLookup(), { ...filters, nativeWrong: native.map((row) => row.uid) });
      if (!filters.bound || !reviewAllowed()) return rows;
      const bound = new Set((records.videoLinks || []).filter(link => !link.deleted && window.VerbaVideo.normalize(link)).map(link => link.key));
      const attempts = new Map(records.attempts.map(row => [row.uid, row]));
      return rows.filter(row => {
        const [id, section] = row.uid.split(/:+/);
        const attempt = attempts.get(row.uid);
        const key = row.paper_key || attempt?.paper_key || id;
        return row.wrong && window.VerbaVideo.scopes({ paper_key: key }, { ...row,
          section_id: row.section_id || attempt?.section_id || row.section || section }).some(([scope]) => bound.has(scope));
      });
    }

    function startRedo(rows) {
      const playable = rows.filter((row) => row.options?.length && row.answer);
      if (!playable.length) { showToast("当前没有可重练的题目。"); return; }
      redo = { rows: playable, index: 0, answers: Object.create(null), started: performance.now() };
      navigate("mistakes");
    }

    function renderRedo(root) {
      const current = redo.rows[redo.index];
      if (!current) {
        const result = tools.gradeRound(redo.rows, redo.answers, performance.now() - redo.started);
        root.innerHTML = `
          <h1 class="page-title">错题重练</h1>
          <section class="card"><h2 class="card-title">本轮结算</h2>
            <p>攻克率 ${result.accuracy}% · 答对 ${result.correct} / ${result.total} 题</p>
            <button class="btn-primary" id="redo-exit">返回错题拾遗</button></section>`;
      } else {
        const chosen = redo.answers[current.uid];
        const correct = chosen === current.answer;
        root.innerHTML = `
          <h1 class="page-title">错题重练</h1>
          <section class="card">
            <h2 class="card-title">${redo.index + 1} / ${redo.rows.length} · ${escapeHtml(current.paper_title || paperByKey(current.paper_key).title)}</h2>
            <p>${escapeHtml(current.stem)}</p>
            ${current.options.map((option) => `<button class="option-btn ${chosen && option[0] === current.answer ? "correct" :
              chosen === option[0] ? "wrong" : ""}" data-redo-option="${escapeHtml(option[0])}" ${chosen ? "disabled" : ""}>${escapeHtml(option)}</button>`).join("")}
            ${chosen ? `<p role="status">${correct ? "回答正确" : "回答有误 · 正确答案 " + escapeHtml(current.answer)}</p>
              <p>${escapeHtml(current.explanation)}</p>` : ""}
            <div class="row">
              ${correct ? '<button id="redo-mastered" class="btn-primary">标记为已掌握</button>' : ""}
              ${chosen ? '<button id="redo-next" class="btn-secondary">下一题</button>' : ""}
              ${chosen ? questionAiButtons(escapeHtml(current.uid)) : ""}
              <button id="redo-exit" class="btn-quiet">返回错题拾遗</button>
            </div>
          </section>`;
        root.querySelectorAll("[data-redo-option]").forEach((button) => {
          button.onclick = () => {
            redo.answers[current.uid] = button.dataset.redoOption;
            recordAnswer(current, button.dataset.redoOption);
            saveState();
            renderPage();
          };
        });
        if (chosen && !correct) mountMistakeTags(root.querySelector("section"), current.uid);
        if (chosen) mountVideo(root.querySelector("section"), paperByKey(current.paper_key), current);
        bindQuestionAI(root, [current], undefined, chosen);
        const next = () => {
          redo.index += 1;
          if (redo.index === redo.rows.length) {
            const attempt = state.webRecords.attempts.findLast((row) => row.uid === current.uid && row.chosen);
            if (attempt) { attempt.round_finished = true; saveState(); }
          }
          renderPage();
        };
        const mastered = root.querySelector("#redo-mastered");
        if (mastered) mastered.onclick = () => { setMastery(current.uid, true); saveState(); next(); };
        const nextButton = root.querySelector("#redo-next");
        if (nextButton) nextButton.onclick = next;
      }
      root.querySelector("#redo-exit").onclick = () => { redo = null; renderPage(); };
    }

    let drill;
    const clock = ms => [Math.floor(ms / 60000), Math.floor(ms / 1000) % 60].map(n => String(n).padStart(2, "0")).join(":");
    function countTime() {
      const now = Math.min(Date.now(), drill.end);
      const type = tools.sectionName(drill.rows[drill.index].uid);
      drill.times[type] += Math.max(0, now - drill.since);
      drill.since = now;
    }
    function submit() {
      if (!drill || drill.result) return;
      clearInterval(drill.timer);
      countTime();
      drill.result = tools.gradeRound(drill.rows, drill.answers, drill.since - drill.start);
      for (const { row, chosen, correct } of drill.result.details) {
        if (!chosen) continue;
        recordAnswer(row, chosen, true);
        setMastery(row.uid, correct);
      }
      saveState();
      if (state.page === "mistakes") renderPage();
    }

    function drillSetup(body) {
      const select = (key, name, options) => `<label>${name} <select class="select-control" name="${key}">
        ${options.map(label => `<option>${label}</option>`).join("")}</select></label>`;
      body.innerHTML = `<form class="card sprint-form">
        <h2 class="card-title">智能错题组卷</h2>
        <div class="row">${select("exam", "范围", ["全部", "四级", "六级", "考研"])}
          ${select("order", "策略", ["高频错题优先", "久未复习优先", "仅待攻克错题"])}
          <label>错因 <select class="select-control" name="cause"><option value="">全部错因</option>
            ${window.VerbaMistakeTags.presets.map(([id, label]) => `<option value="${id}">${label}</option>`).join("")}</select></label>
          ${select("count", "题量", [5, 10, 15, 20, "全部"])}
          ${select("minutes", "限时", ["不限时", "10 分钟", "20 分钟"])}</div>
        <div class="row">${["听力", "选词填空", "完形填空", "段落匹配", "阅读新题型", "仔细阅读"]
          .map(type => `<label><input type="checkbox" name="types" value="${type}"> ${type}</label>`).join("")}</div>
        <p class="muted">不勾选即全部客观题。题量不足时按可用题数开考。</p>
        <div class="row"><button class="btn-primary">开始小测</button><span role="status"></span></div></form>`;
      body.querySelector("form").onsubmit = event => {
        event.preventDefault();
        const data = new FormData(event.target);
        const rows = tools.selectDrill(currentMistakes({ pending: false, kind: "wrong" }), state.webRecords, state.snapshot.study, {
          exam: ({ 四级: "cet4", 六级: "cet6", 考研: "kaoyan" })[data.get("exam")],
          cause: data.get("cause"), order: data.get("order"), types: data.getAll("types"),
          count: data.get("count") === "全部" ? Infinity : Number(data.get("count")),
        });
        if (!rows.length) {
          body.querySelector("[role=status]").textContent = "没有符合条件的错题。请放宽筛选，或先打开对应原卷缓存题目。";
          return;
        }
        const start = Date.now(), limit = parseInt(data.get("minutes"), 10);
        drill = { rows, start, since: start, end: limit ? start + limit * 60000 : Infinity, index: 0,
          times: Object.fromEntries(rows.map(r => [tools.sectionName(r.uid), 0])), answers: Object.create(null) };
        if (limit) drill.timer = setInterval(() => {
          const remaining = drill.end - Date.now();
          if (remaining <= 0) return submit();
          const timer = document.querySelector("#drill-clock");
          if (timer) timer.textContent = clock(remaining + 999);
        }, 250);
        renderPage();
      };
    }

    function renderDrill(root) {
      const { index, rows, answers, result } = drill;
      const row = rows[index], paper = paperByKey(row.paper_key);
      const section = paper.sections?.find(s => s.id === (row.section_id || row.section));
      const context = row.section === "listening" ? paper.transcript :
        section?.passages?.map(([start, end, , visible]) => paper.passage.slice(start, visible ?? end)).join("\n") || paper.passage;
      const detail = result?.details[index];
      const esc = value => escapeHtml(value || "");
      root.innerHTML = `<div class="page-header"><h1 class="page-title">智能错题组卷</h1>
        <button class="btn-quiet" id="drill-exit">${result ? "返回错题拾遗" : "放弃本次"}</button></div>
        <section class="card sprint-form">
        ${result ? `<h2 class="card-title">正确率 ${result.accuracy}% · 攻克 ${result.details.filter(d => d.correct && !d.row.resolved).length} 题</h2>
          <p>${Object.entries(drill.times).map(([name, ms]) => name + " " + clock(ms)).join(" · ")}</p>`
          : `<strong>已答 ${Object.keys(answers).length} / ${rows.length} · <span id="drill-clock">${isFinite(drill.end) ? clock(drill.end - Date.now() + 999) : "不限时"}</span></strong>`}
        <div class="row">${rows.map((r, i) => `<button data-drill="${i}" class="${i === index ? "btn-primary" : "btn-secondary"}">
          ${i + 1}${result ? (result.details[i].correct ? " ✓" : " ×") : answers[r.uid] ? " •" : ""}</button>`).join("")}</div>
        <strong>${esc(paper.title)} · 第 ${Number(row.q_no)} 题</strong>
        <p>${esc(row.stem)}</p>
        ${context ? `<details><summary>查看原卷上下文</summary><div class="ws-pre">${esc(context)}</div></details>` : ""}
        <div>${row.options.map(option => `<button class="option-btn ${result && option[0] === row.answer ? "correct" :
          answers[row.uid] === option[0] ? (result ? "wrong" : "selected") : ""}" data-choice="${esc(option[0])}" ${result ? "disabled" : ""}>
          ${answers[row.uid] === option[0] ? "● " : ""}${esc(option)}</button>`).join("")}</div>
        ${result ? `<div class="explain-box">作答 ${esc(detail.chosen) || "未答"} · 正确答案 ${esc(row.answer)}
          <p class="ws-pre">${esc(row.explanation) || "原卷未提供解析"}</p></div>` : ""}
        <div class="row">${index + 1 < rows.length ? `<button class="btn-secondary" data-drill="${index + 1}">下一题</button>` : ""}
          ${result ? "" : '<button class="btn-primary" id="drill-submit">交卷</button>'}</div></section>`;
      if (result && !detail.correct) mountMistakeTags(root.querySelector(".explain-box"), row.uid);
      if (result) mountVideo(root.querySelector(".explain-box"), paper, row);
      root.querySelector("#drill-exit").onclick = () => {
        if (!result && !confirm("放弃本次小测？本轮作答不会保存。")) return;
        clearInterval(drill.timer);
        drill = null;
        renderPage();
      };
      root.querySelectorAll("[data-drill]").forEach(button => button.onclick = () => {
        if (!result) countTime();
        drill.index = Number(button.dataset.drill);
        renderDrill(root);
      });
      if (result) return;
      root.querySelector("#drill-submit").onclick = submit;
      root.querySelectorAll("[data-choice]").forEach(button => button.onclick = () => {
        if (Date.now() >= drill.end) return submit();
        answers[row.uid] = button.dataset.choice;
        renderDrill(root);
      });
    }

    function renderMistakes(root) {
      if (drill) { renderDrill(root); return; }
      if (redo) { renderRedo(root); return; }
      const activeHighlights = window.VerbaHighlights.filterHighlights(state.webRecords.highlights, allPapers());
      root.innerHTML = `
        <div class="page-header">
          <div><h1 class="page-title">错题拾遗</h1></div>
          <div class="phrasebook-tabs" role="tablist" aria-label="错题与精读摘抄切换">
            <button type="button" class="${mistakesTab === "mistakes" ? "btn-primary" : "btn-quiet"}" data-mistakes-tab="mistakes" aria-pressed="${mistakesTab === "mistakes"}">错题与收藏</button>
            <button type="button" class="${mistakesTab === "drill" ? "btn-primary" : "btn-quiet"}" data-mistakes-tab="drill" aria-pressed="${mistakesTab === "drill"}">智能错题组卷</button>
            <button type="button" class="${mistakesTab === "phrases" ? "btn-primary" : "btn-quiet"}" data-mistakes-tab="phrases" aria-pressed="${mistakesTab === "phrases"}">精读摘抄本（${activeHighlights.length}）</button>
          </div>
        </div>
        <div id="mistakes-tab-body"></div>`;
      root.querySelectorAll("[data-mistakes-tab]").forEach((button) => {
        button.onclick = () => { mistakesTab = button.dataset.mistakesTab; renderMistakes(root); };
      });
      const body = root.querySelector("#mistakes-tab-body");
      if (mistakesTab === "drill") return drillSetup(body);
      if (mistakesTab === "phrases") {
        body.innerHTML = `
          <div class="card row mistake-filters">
            <select class="select-control" id="phrase-color" aria-label="标注颜色">
              <option value="">全部颜色</option><option value="yellow">黄色标注</option><option value="green">绿色标注</option><option value="blue">蓝色标注</option>
            </select>
            <select class="select-control" id="phrase-paper" aria-label="摘抄试卷筛选">
              <option value="">全部试卷</option>${allPapers().map((paper) =>
                `<option value="${escapeHtml(paper.paper_key)}">${escapeHtml(paper.title)}</option>`).join("")}
            </select>
            <input id="phrase-query" class="input-control" type="search" placeholder="搜索摘抄或札记" aria-label="搜索摘抄或札记">
            <button id="phrase-export" class="btn-secondary" type="button">导出全部摘抄 Markdown</button>
          </div><div id="phrase-results"></div>`;
        const result = body.querySelector("#phrase-results");
        const redrawPhrases = () => {
          const rows = window.VerbaHighlights.filterHighlights(state.webRecords.highlights, allPapers(), phraseFilters);
          body.querySelector("#phrase-export").disabled = !rows.length;
          result.innerHTML = rows.length ? rows.map((row, index) => `
            <article class="card phrasebook-card" data-highlight-color="${escapeHtml(row.color)}">
              <div class="row space-between">
                <strong>${escapeHtml(row.paper_title)} · ${row.target === "transcript" ? "听力原文" : "正文"}</strong>
                <span class="muted">${window.VerbaHighlights.COLORS[row.color] || ""}色标注</span>
              </div>
              <blockquote>${escapeHtml(row.text)}</blockquote>
              ${row.note ? `<p class="muted">札记：${escapeHtml(row.note)}</p>` : ""}
              <div class="row">
                <button type="button" class="btn-quiet" data-phrase-copy="${index}">复制佳句</button>
                <button type="button" class="btn-quiet" data-phrase-open="${index}">打开原卷</button>
              </div>
            </article>`).join("") : '<p class="card muted">暂无符合筛选的精读摘抄。在研习案台划词并选择颜色标注后，此处会自动汇总。</p>';
          result.querySelectorAll("[data-phrase-copy]").forEach((button) => {
            button.onclick = () => {
              const text = rows[Number(button.dataset.phraseCopy)]?.text || "";
              if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(() => showToast("已复制佳句。")).catch(() => showToast("复制失败，请手动选中。"));
              else showToast("当前环境不支持一键复制。");
            };
          });
          result.querySelectorAll("[data-phrase-open]").forEach((button) => {
            button.onclick = () => {
              const row = rows[Number(button.dataset.phraseOpen)];
              if (row) openHighlight(row);
            };
          });
        };
        for (const key of ["color", "paper", "query"]) {
          const input = body.querySelector("#phrase-" + key);
          input.value = phraseFilters[key];
          input[key === "query" ? "oninput" : "onchange"] = () => { phraseFilters[key] = input.value; redrawPhrases(); };
        }
        body.querySelector("#phrase-export").onclick = () => tools.download(
          window.VerbaHighlights.exportAllNotes(window.VerbaHighlights.filterHighlights(state.webRecords.highlights, allPapers(), phraseFilters), allPapers()),
          "精读摘抄本.md"
        );
        redrawPhrases();
        return;
      }
      if (!currentMistakes({}).length) {
        body.innerHTML = `<section class="card"><h2 class="card-title">还没有错题或收藏</h2>
          <p class="muted">练习中答错或收藏的题目会出现在这里。</p>
          <button class="btn-primary" id="review-start">去真题文库</button></section>`;
        body.querySelector("#review-start").onclick = openLibrary;
        return;
      }
      const mobile = matchMedia("(max-width: 920px)").matches;
      body.innerHTML = `
        <details class="card review-filter" ${mobile ? "" : "open"}>
          <summary>筛选与搜索</summary>
          <div class="row mistake-filters">
          <select class="select-control" id="mistake-kind" aria-label="记录类型">
            <option value="all">全部</option><option value="wrong">错题</option><option value="favorite">收藏</option>
          </select>
          <select class="select-control" id="mistake-paper" aria-label="试卷筛选">
            <option value="">全部试卷</option>${allPapers().map((paper) =>
              `<option value="${escapeHtml(paper.paper_key)}">${escapeHtml(paper.title)}</option>`).join("")}
          </select>
          <input id="mistake-query" class="input-control" type="search" placeholder="搜索题目" aria-label="搜索题目">
          <label><input id="mistake-pending" type="checkbox"> 只看待攻克</label>
          ${reviewAllowed() ? '<label><input id="mistake-bound" type="checkbox"> 已绑定讲解</label>' : ""}
          </div>
        </details>
        <div class="row review-actions">
          <button id="mistake-redo" class="btn-primary">重做当前错题</button>
          <button id="mistake-export" class="btn-secondary">导出 Markdown</button>
        </div><div id="mistake-results"></div>`;
      const result = body.querySelector("#mistake-results");
      const redraw = () => {
        const rows = currentMistakes();
        body.querySelector(".review-filter summary").textContent = `筛选与搜索 · ${rows.length} 条`;
        body.querySelector("#mistake-redo").hidden = !rows.some((row) => row.wrong && row.options?.length);
        body.querySelector("#mistake-export").hidden = !rows.length;
        result.innerHTML = rows.length ? rows.map((row, index) => `
          <article class="card">
            <div class="row space-between"><strong>${escapeHtml(row.paper_title || row.uid)}
              ${row.q_no ? " · 第 " + row.q_no + " 题" : ""}</strong>
              <span class="muted">${row.wrong ? (row.resolved ? "已掌握" : "待攻克") : "收藏"}</span></div>
            <p>${escapeHtml(row.stem)}</p>
            ${row.explanation ? `<div class="explain-box">${escapeHtml(row.explanation)}</div>` : ""}
            ${row.options?.length ? questionAiButtons(escapeHtml(row.uid)) : ""}
            ${row.paper_key && allPapers().some((paper) => paper.paper_key === row.paper_key) ?
              `<button class="btn-quiet" type="button" data-open-question="${index}">查看原题</button>` : ""}
            ${row.wrong ? `<button class="btn-quiet" data-mistake-index="${index}">${row.resolved ? "恢复" : "标记为已掌握"}</button>` : ""}
          </article>`).join("") : (mistakeFilters.bound && reviewAllowed()
          ? '<p class="card muted">没有匹配的绑定。可清除筛选，或在判分后的解析中为本题、大题或整卷绑定讲解。</p>'
          : '<p class="card muted">暂无符合筛选的记录。试试清除筛选，或先去真题研习完成一次练习。</p>');
        const papers = new Map(allPapers().map(p => [p.paper_key, p]));
        // A synced mistake can arrive before the full paper has been cached here.
        const attempts = new Map(state.webRecords.attempts.map(a => [a.uid, a]));
        result.querySelectorAll("article").forEach((node, i) => {
          const row = rows[i];
          if (!row.wrong) return;
          mountMistakeTags(node, row.uid);
          const attempt = attempts.get(row.uid);
          const [id, part, number] = row.uid.split(/:+/);
          const key = row.paper_key || attempt?.paper_key || id;
          const paper = papers.get(key) || { paper_key: key, title: row.paper_title, exam: row.exam };
          mountVideo(node, paper, { ...row, section_id: row.section_id || attempt?.section_id || row.section || part,
            q_no: row.q_no || attempt?.q_no || (/^[0-9]+$/.test(number) ? number : "") });
        });
        bindQuestionAI(result, rows);
        for (const button of result.querySelectorAll("[data-open-question]")) button.onclick = () => {
          const row = rows[Number(button.dataset.openQuestion)];
          openQuestion(row.paper_key, row.uid);
        };
        result.querySelectorAll("[data-mistake-index]").forEach((button) => {
          button.onclick = () => {
            const row = rows[Number(button.dataset.mistakeIndex)];
            setMastery(row.uid, !row.resolved);
            saveState();
            redraw();
          };
        });
      };
      for (const key of ["kind", "paper", "query", "pending", "bound"]) {
        const input = body.querySelector("#mistake-" + key);
        if (!input) continue;
        const check = key === "pending" || key === "bound";
        if (check) input.checked = mistakeFilters[key];
        else input.value = mistakeFilters[key];
        input[key === "query" ? "oninput" : "onchange"] = () => {
          mistakeFilters[key] = check ? input.checked : input.value;
          redraw();
        };
      }
      body.querySelector("#mistake-redo").onclick = () => startRedo(currentMistakes().filter((row) => row.wrong));
      body.querySelector("#mistake-export").onclick = () => tools.download(tools.mistakeExport(currentMistakes()
        .map((row) => ({ ...row, q_no: row.q_no || "—", paper_key: row.paper_key || row.uid }))), "错题整理稿.md");
      redraw();
    }

    return {
      recordAnswer, setMastery, currentMistakes, startRedo, renderMistakes,
      drillPending: () => Boolean(drill && !drill.result),
      snapshotView: () => ({
        tab: mistakesTab,
        filters: { ...mistakeFilters },
        phraseFilters: { ...phraseFilters },
      }),
      restoreView: (saved) => {
        if (!saved) return;
        if (["mistakes", "drill", "phrases"].includes(saved.tab)) mistakesTab = saved.tab;
        if (saved.filters && typeof saved.filters === "object") Object.assign(mistakeFilters, saved.filters);
        if (saved.phraseFilters && typeof saved.phraseFilters === "object") Object.assign(phraseFilters, saved.phraseFilters);
      },
    };
  }

  root.VerbaAppReview = { create };
})(window);
