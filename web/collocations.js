// One lazy asset for submitted text and the local flash/meaning deck.
(function (root) {
  "use strict";
  const labels = { polysemy: "熟词僻义", collocation: "固定搭配" };
  let pending;

  function compile(data) {
    const invalid = () => { throw new Error("词块库格式不正确，请更新离线资源后重试。"); };
    if (data?.version !== 1 || !Array.isArray(data.items) || !data.items.length) invalid();
    const keys = new Set(), index = new Map();
    for (const row of data.items) {
      if (!row || !Object.hasOwn(labels, row.kind) || !Array.isArray(row.exams) || !row.exams.length ||
          !["key", "expr", "common", "examMeaning", "example"].every(k => typeof row[k] === "string" && row[k].trim()) ||
          keys.has(row.key) || row.expr.length > 160) invalid();
      keys.add(row.key);
      const parts = row.expr.toLowerCase().trim().split(/\s+/);
      const gap = parts.indexOf("...");
      if (gap === 0 || gap === parts.length - 1 || gap !== parts.lastIndexOf("...")) invalid();
      const start = parts[0];
      if (!index.has(start)) index.set(start, []);
      index.get(start).push({ row, parts, gap });
    }
    return { items: data.items, index };
  }

  function load() {
    if (!pending) pending = fetch("./collocations.json").then(response => {
      if (!response.ok) throw new Error("词块库未缓存，请联网打开一次后再离线使用。");
      return response.json();
    }).then(compile).catch(error => { pending = null; throw error; });
    return pending;
  }

  // Index by first whole token. No data-supplied regex; never bridge punctuation or paragraphs.
  function match(text, library, exam) {
    const tokens = Array.from(text.matchAll(/[A-Za-z0-9_]+(?:['’-][A-Za-z0-9_]+)*/g), m =>
      ({ word: m[0].toLowerCase(), start: m.index, end: m.index + m[0].length }));
    const matches = [];
    function lengthAt(i, parts, gap) {
      for (let skip = 1; skip <= (gap < 0 ? 1 : 5); skip++) {
        const size = parts.length + skip - 1;
        if (i + size > tokens.length) break;
        let j = 1;
        for (; j < size; j++) {
          const prev = tokens[i+j-1], cur = tokens[i+j];
          if (!/^[ \t]+$/.test(text.slice(prev.end, cur.start))) break;
          if (gap >= 0 && j >= gap && j < gap + skip) {
            if (!/^[a-z]/.test(cur.word)) break;
          } else if (cur.word !== parts[gap >= 0 && j > gap ? j - skip + 1 : j]) break;
        }
        if (j === size) return size;
      }
      return 0;
    }
    for (let i = 0; i < tokens.length; i++) {
      let best = 0, item;
      for (const { row, parts, gap } of library.index.get(tokens[i].word) || []) {
        if (exam && !row.exams.includes(exam)) continue;
        const size = lengthAt(i, parts, gap);
        if (size > best) { best = size; item = row; }
      }
      if (best) {
        matches.push({ start: tokens[i].start, end: tokens[i+best-1].end, item });
        i += best - 1;
      }
    }
    return matches;
  }

  // Overlay the original UTF-16 offsets, including fragments already split by marks or syntax hints.
  function decorate(fragment, hits, open) {
    if (!hits.length) return;
    const doc = fragment.ownerDocument;
    const walker = doc.createTreeWalker(fragment, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    let cursor = 0, next = 0;
    for (const node of nodes) {
      const end = cursor + node.length;
      if (next < hits.length && hits[next].start < end) {
        const parts = doc.createDocumentFragment();
        let offset = cursor;
        while (next < hits.length && hits[next].start < end) {
          const hit = hits[next];
          const from = Math.max(cursor, hit.start);
          if (offset < from) parts.append(node.data.slice(offset - cursor, from - cursor));
          const span = doc.createElement("span");
          span.className = "collocation-hit";
          span.dataset.chunk = hit.item.key;
          span.setAttribute("role", "button");
          span.setAttribute("aria-label", hit.item.expr);
          span.tabIndex = from === hit.start ? 0 : -1;
          offset = Math.min(end, hit.end);
          span.textContent = node.data.slice(from - cursor, offset - cursor);
          span.onclick = event => {
            if (doc.getSelection()?.isCollapsed !== false) {
              event.stopPropagation();
              open(hit, span);
            }
          };
          span.onkeydown = event => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              event.stopPropagation();
              open(hit, span);
            }
          };
          parts.append(span);
          if (hit.end > end) break;
          next++;
        }
        if (offset < end) parts.append(node.data.slice(offset - cursor));
        node.replaceWith(parts);
      }
      cursor = end;
    }
  }

  function showCard(hit, trigger, source, paper, env) {
    if (!trigger.isConnected || !env.reviewAllowed()) return;
    const item = hit.item;
    const dialog = document.createElement("dialog");
    dialog.className = "quick-dialog chunk-card";
    dialog.setAttribute("aria-label", labels[item.kind]);
    dialog.innerHTML = `<header class="row space-between"><strong></strong><button type="button" class="btn-quiet">关闭</button></header>
      <h2 class="card-title"></h2>
      <dl><dt>常见义</dt><dd></dd><dt>考场高频义</dt><dd></dd><dt>例句</dt><dd lang="en"></dd></dl>
      <button class="btn-primary" type="button">带原句收入生词本</button><small role="status"></small>`;
    dialog.querySelector("strong").textContent = labels[item.kind];
    dialog.querySelector("h2").textContent = item.expr;
    dialog.querySelectorAll("dd").forEach((el, i) => { el.textContent = [item.common, item.examMeaning, item.example][i]; });
    dialog.querySelector(".btn-quiet").onclick = () => dialog.close();
    dialog.querySelector(".btn-primary").onclick = () => {
      if (!env.reviewAllowed()) return;
      const core = root.VerbaVocabCore;
      const text = source.textContent;
      let sentence = root.VerbaStudyTools.selectionSentence(text, hit.start, hit.end);
      // Only shorten oversized contexts, keeping the clicked phrase inside the 800-character budget.
      if (sentence.length > 800) {
        const start = Math.max(0, hit.start - 340);
        sentence = text.slice(start, start + 800).trim();
      }
      const context = { paper_key: paper.paper_key, uid: source.dataset.sourceUid || paper.paper_key,
        title: paper.title, sentence, section: paper.section || "reading" };
      try {
        env.mergeSavedProgress();
        const cards = env.state.snapshot.vocabulary;
        const old = cards.find(c => core.wordKey(c.term) === core.wordKey(item.expr));
        const tags = core.normalizeTags([...(old?.tags || []), labels[item.kind]], true);
        root.VerbaVocabPage.addWords(cards, [{ term: item.expr, meaning: item.examMeaning, tags, contexts: [context] }]);
        if (old) {
          old.tags = tags;
          if (!old.meaning.includes(item.examMeaning)) old.meaning = core.textField(old.meaning + "；" + item.examMeaning, 3000);
          old.updated_at = Math.max(Date.now()/1000, (old.updated_at || 0) + .001);
        }
        env.saveState();
        dialog.close();
        env.showToast("已收入生词本 · " + labels[item.kind]);
      } catch (error) { dialog.querySelector("[role=status]").textContent = error.message; }
    };
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    document.body.append(dialog);
    root.VerbaExperience.openDialog(dialog, ".btn-primary", trigger);
  }

  function bind(view, paper, env, redraw) {
    const overlays = new Map();
    for (const toggle of view.querySelectorAll("[data-collocations]")) {
      const status = toggle.parentElement.querySelector("small");
      const sources = toggle.closest(".workbench-passage-card").querySelectorAll('[data-highlight-target="passage"]');
      toggle.onchange = async () => {
        if (!env.reviewAllowed()) return;
        try {
          status.textContent = toggle.checked ? "载入中…" : "";
          const library = toggle.checked ? await load() : null;
          if (!toggle.isConnected || !env.reviewAllowed() || toggle.checked !== !!library) return;
          let count = 0;
          for (const source of sources) {
            if (!library) overlays.delete(source);
            else {
              const hits = match(source.textContent, library, paper.exam);
              count += hits.length;
              overlays.set(source, fragment => decorate(fragment, hits, (hit, node) => showCard(hit, node, source, paper, env)));
            }
          }
          redraw();
          status.textContent = library ? count ? "点击虚线查看 · " + count + " 处" : "本篇未匹配到词块" : "";
        } catch (error) {
          if (!toggle.isConnected || !toggle.checked) return;
          toggle.checked = false;
          status.textContent = error.message;
        }
      };
    }
    return overlays;
  }

  async function deck(page, exam, trigger) {
    const dialog = document.createElement("dialog");
    dialog.className = "quick-dialog";
    dialog.setAttribute("aria-label", "熟词僻义与搭配");
    dialog.innerHTML = `<header class="row space-between"><h2 class="card-title">熟词僻义与搭配</h2>
      <button class="btn-quiet" type="button">关闭</button></header>
      <select class="select-control" aria-label="卡组范围"><option value="">全部词块</option>
        <option value="polysemy">熟词僻义</option><option value="collocation">固定搭配</option></select>
      <p role="status">正在读取词块库…</p><div class="row">
      <button class="btn-primary" data-mode="quick-flash" disabled>闪卡速刷</button>
      <button class="btn-secondary" data-mode="meaning" disabled>释义测验</button></div>`;
    dialog.querySelector(".btn-quiet").onclick = () => dialog.close();
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    document.body.append(dialog);
    root.VerbaExperience.openDialog(dialog, "select", trigger);
    const status = dialog.querySelector("[role=status]");
    const select = dialog.querySelector("select");
    const buttons = dialog.querySelectorAll("[data-mode]");
    try {
      const { items } = await load();
      if (!dialog.open) return;
      const rows = () => items.filter(row => row.exams.includes(exam) && (!select.value || select.value === row.kind));
      select.onchange = () => {
        const count = rows().length;
        status.textContent = root.ExamKit.exams[exam] + " · " + count + " 张词卡 · 按章节练习";
        for (const button of buttons) button.disabled = !count;
      };
      select.onchange();
      for (const button of buttons) button.onclick = async () => {
        for (const item of buttons) item.disabled = true;
        select.disabled = true;
        try {
          const words = rows().map(item => ({ term: item.expr, meaning: item.examMeaning, tags: [labels[item.kind]] }));
          const name = labels[select.value] || "熟词僻义与搭配";
          const result = await root.VerbaDicts.importFile(new File([JSON.stringify(words)], name + ".json"));
          if (!dialog.open || !trigger.isConnected) return;
          root.VerbaVocabStudy.registerLocal(page.study, result.book);
          dialog.close();
          page.activateBook(result.book, result, button.dataset.mode);
        } catch (error) {
          select.disabled = false;
          for (const item of buttons) item.disabled = false;
          status.textContent = error.message;
        }
      };
    } catch (error) { status.textContent = error.message; }
  }

  root.VerbaCollocations = { compile, match, bind, deck, load };
})(typeof window === "undefined" ? globalThis : window);
