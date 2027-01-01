// Vocabulary library implementation.
(function (root) {
  "use strict";
  const dueFormat = new Intl.DateTimeFormat("zh-CN", {
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  });
  function methods({ core, scores, addWords, editWord, deleteWord, LIBRARY_PAGE_SIZE }) {
    return {
      toggleLibrary() {
        this.restoreToken += 1;
        if (!this.library) this.parkRound();
        this.selectingWords = false;
        this.selectedWords.clear();
        this.library = !this.library;
        this.notification = "";
        if (!this.library) this.resume();
        this.render(this.root);
      },

      libraryMarkup() {
        return `<section class="card vocab-library" aria-labelledby="vocab-library-title">
          <div class="row space-between">
            <h2 class="card-title" id="vocab-library-title">生词本</h2>
            <button class="btn-primary" type="button" id="vocab-new" aria-haspopup="dialog">＋ 添加单词</button>
            <button class="btn-secondary" type="button" id="vocab-errorbook-open">错词集中营</button>
          </div>
          <div class="row vocab-library-tools">
            <input id="vocab-library-search" type="search" class="input-control" aria-label="搜索生词本" placeholder="搜索英文或中文释义" />
            <select id="vocab-library-tag" class="select-control" aria-label="按标签筛选"></select>
          </div>
          <div class="library-toolbar">
          <details class="library-transfer">
            <summary>导入与导出</summary>
            <div class="row">
            <button id="vocab-library-import" class="btn-secondary">导入词表</button>
            <button id="vocab-library-export" class="btn-quiet">导出 TSV</button>
            ${this.exportMenu("vocab-library-formats")}
            <input type="file" id="vocab-library-file" accept=".txt,.tsv,.csv,.json" hidden />
            </div>
          </details>
          <button id="vocab-multiselect" class="btn-quiet" type="button" aria-pressed="false" aria-controls="vocab-library-results">多选</button>
          </div>
          <div id="vocab-paper-filter" class="row vocab-paper-filter" hidden></div>
          <dialog class="word-editor" id="word-editor" aria-labelledby="word-editor-title">
          <h2 id="word-editor-title" class="card-title">添加单词</h2>
          <form id="vocab-library-edit" class="vocab-add">
            <input id="vocab-edit-term" class="input-control" aria-label="编辑英文单词或短语" placeholder="英文单词或短语" required maxlength="160" />
            <textarea id="vocab-edit-meaning" class="input-control" aria-label="编辑中文释义" placeholder="中文释义（可选）" rows="1" maxlength="3000"></textarea>
            <div class="row vocab-tag-edit">
              <input id="vocab-edit-tags" class="input-control" aria-label="词条标签" placeholder="标签用逗号分隔">
              ${["高频", "熟词僻义", "写作亮点", "易混"].map((tag) =>
                `<button type="button" class="btn-quiet" data-tag-preset="${tag}">${tag}</button>`).join("")}
            </div>
            <div class="row">
              <button id="vocab-edit-save" class="btn-primary" type="submit">新增词条</button>
              <button id="vocab-edit-clear" class="btn-quiet" type="button">取消</button>
            </div>
            <div class="similar-words" id="vocab-editor-similar"></div>
            <span role="alert" id="word-edit-error"></span>
          </form>
          </dialog>
          <div class="row vocab-selection" hidden>
            <label><input id="vocab-select-filtered" type="checkbox"> 全选筛选结果</label>
            <output id="vocab-batch-count"></output>
          </div>
          <div class="row vocab-batch" hidden>
            <input id="vocab-batch-tag" class="input-control" aria-label="批量标签" placeholder="批量标签">
            <button id="vocab-batch-apply" class="btn-secondary" type="button">批量打标</button>
            <button id="vocab-batch-export" class="btn-secondary" type="button">批量导出 Anki TSV</button>
            <button id="vocab-batch-delete" class="btn-quiet" type="button">批量删除</button>
          </div>
          <div class="row vocab-tag-actions" hidden>
            <button id="vocab-tag-dictate" class="btn-secondary" type="button">专练标签 · 听写</button>
            <button id="vocab-tag-quick" class="btn-secondary" type="button">专练标签 · 速刷</button>
          </div>
          <ul class="vocab-library-results" id="vocab-library-results"></ul>
          <div class="row space-between" id="vocab-library-paging">
            <span id="vocab-library-count" class="muted" role="status"></span>
            <div class="row"><button class="btn-quiet" id="vocab-library-prev">上一页</button><button class="btn-quiet" id="vocab-library-next">下一页</button></div>
          </div>
        </section>`;
      },

      bindLibrary() {
        const search = this.el("vocab-library-search");
        search.value = this.libraryQuery;
        search.oninput = () => {
          this.libraryQuery = search.value;
          this.libraryPage = 0;
          clearTimeout(this.librarySearchTimer);
          this.librarySearchTimer = setTimeout(() => {
            if (this.el("vocab-library-search") === search) this.renderLibraryRows(true);
          }, 170);
        };
        this.el("vocab-library-tag").onchange = (event) => {
          this.libraryTag = event.target.value;
          this.libraryPage = 0;
          this.renderLibraryRows();
        };
        for (const button of this.root.querySelectorAll("[data-tag-preset]")) button.onclick = () => {
          const field = this.el("vocab-edit-tags");
          try {
            const tags = core.tagsFromInput(field.value);
            const tag = button.dataset.tagPreset;
            field.value = core.tagsToInput(core.normalizeTags(tags.includes(tag) ? tags.filter((item) => item !== tag) : [...tags, tag], true));
          } catch (error) { this.notice(error.message); }
        };
        this.bindBatch();
        this.el("vocab-library-prev").onclick = () => { this.libraryPage -= 1; this.renderLibraryRows(); };
        this.el("vocab-library-next").onclick = () => { this.libraryPage += 1; this.renderLibraryRows(); };
        const editor = this.el("word-editor");
        const openEditor = card => {
          this.loadEditor(card);
          this.el("word-editor-title").textContent = card ? "编辑词条" : "添加单词";
          this.el("word-edit-error").textContent = "";
          editor.showModal();
          this.api.holdDialog?.(editor);
          this.el("vocab-edit-term").focus();
        };
        this.el("vocab-new").onclick = () => openEditor(null);
        this.el("vocab-edit-clear").onclick = () => editor.close();
        editor.onclose = () => { this.editing = null; };
        this.el("vocab-library-edit").onsubmit = (event) => {
          event.preventDefault();
          try {
            editWord(this.snapshot.vocabulary, this.editing, {
              term: this.el("vocab-edit-term").value, meaning: this.el("vocab-edit-meaning").value,
              tags: core.tagsFromInput(this.el("vocab-edit-tags").value),
            });
            editor.close();
            this.wordsChanged("已保存词条。");
          } catch (error) {
            this.el("word-edit-error").textContent = error.message;
          }
        };
        this.el("vocab-library-results").onclick = async (event) => {
          const button = event.target.closest("button[data-vocab-card]");
          if (!button) return;
          const key = button.dataset.vocabCard;
          const card = this.snapshot.vocabulary.find((row) => core.wordKey(row.term) === key);
          if (!card) return;
          if (button.dataset.action === "edit") {
            openEditor(card);
          } else if (await window.VerbaExperience.ask({ title: "删除词卡", message: "删除词卡「" + card.term + "」？", trigger: button })) {
            deleteWord(this.snapshot.vocabulary, key);
            if (this.editing === key) this.loadEditor(null);
            this.wordsChanged("已删除词条。");
          }
        };
        const fileInput = this.el("vocab-library-file");
        this.el("vocab-library-import").onclick = () => fileInput.click();
        fileInput.onchange = async () => {
          const file = fileInput.files[0];
          fileInput.value = "";
          if (!file) return;
          const library = this.el("vocab-library-edit");
          try {
            if (file.size > core.MAX_DICT_BYTES) throw new Error("词表文件超过 12 MiB。");
            const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
            const rows = core.parseWordList(text, file.name.split(".").pop().toLowerCase());
            if (!rows.some((row) => core.normalizeWord(row))) throw new Error("词表中没有可导入的英文词条。");
            if (this.el("vocab-library-edit") !== library) return;
            const count = addWords(this.snapshot.vocabulary, rows);
            this.wordsChanged("新增 " + count + " 个词，已有词卡的复习进度保留。");
          } catch (error) {
            if (this.el("vocab-library-edit") === library) this.notice(error.message);
          }
        };
        this.el("vocab-library-export").onclick = () => {
          const url = URL.createObjectURL(new Blob(["\uFEFF", core.wordListTsv(this.snapshot.vocabulary)],
            { type: "text/tab-separated-values;charset=utf-8" }));
          const link = document.createElement("a");
          link.href = url;
          link.download = "单词本.tsv";
          link.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        };
        this.bindExport(this.el("vocab-library-formats"),
          () => this.filteredLibrary(), () => this.libraryPaper);
        this.loadEditor(this.snapshot.vocabulary.find((row) => core.wordKey(row.term) === this.editing));
        this.renderLibraryRows();
      },

      exportMenu(id) {
        return `<select class="select-control vocab-export-format" id="${id}" aria-label="导出词汇格式">
          <option value="">导出词汇</option><option value="tsv">Anki TSV</option><option value="enhanced">增强 Anki TSV</option><option value="md">Markdown 速记单</option>
          </select>`;
      },

      bindExport(select, rows, paper = () => "") {
        select.onchange = () => {
          const format = select.value;
          select.value = "";
          if (!format) return;
          const chosen = rows().map((row) => scores.projectWord(this.study, row));
          if (!chosen.length) { this.api.toast("当前筛选没有可导出的词。"); return; }
          if (format === "enhanced") { this.api.anki(chosen); return; }
          window.VerbaStudyTools.download(window.VerbaStudyTools.wordExport(chosen, format, paper()),
            "verba-folio-words." + format);
        };
      },

      loadEditor(card) {
        this.editing = card ? core.wordKey(card.term) : null;
        this.el("vocab-edit-term").value = card ? card.term : "";
        this.el("vocab-edit-meaning").value = card ? card.meaning || "" : "";
        this.el("vocab-edit-tags").value = core.tagsToInput(card?.tags);
        this.el("vocab-edit-save").textContent = card ? "保存修改" : "新增词条";
        this.showSimilar(this.el("vocab-editor-similar"), card);
      },

      personalIndex() {
        const cards = this.snapshot.vocabulary;
        if (this.libraryIndex?.cards !== cards || this.libraryIndex.rows.length !== cards.length) {
          const rows = cards.map((card) => ({ card, term: core.wordKey(card.term), meaning: core.wordKey(card.meaning || "") }));
          const tags = [...new Set(cards.flatMap((card) => card.tags || []))].sort();
          this.libraryIndex = { cards, rows, tags };
        }
        return this.libraryIndex;
      },

      filteredLibrary() {
        const query = core.wordKey(this.libraryQuery);
        const tag = this.libraryTag;
        const paper = this.libraryPaper;
        const index = this.personalIndex(), cached = this.libraryFilterCache;
        if (cached?.index === index && cached.query === query && cached.tag === tag && cached.paper === paper) return cached.rows;
        const rows = index.rows.filter(({ card, term, meaning }) => (term.includes(query) || meaning.includes(query))
          && (!tag || card.tags?.includes(tag)) && (!paper || card.contexts?.some((row) => row.paper_key === paper))).map(({ card }) => card);
        this.libraryFilterCache = { index, query, tag, paper, rows };
        return rows;
      },

      bindBatch() {
        this.el("vocab-multiselect").onclick = () => {
          this.selectingWords = !this.selectingWords;
          this.selectedWords.clear();
          this.renderLibraryRows();
        };
        this.el("vocab-library-results").onchange = (event) => {
          const item = event.target;
          if (!item.matches("[data-select-word]")) return;
          if (item.checked) this.selectedWords.add(item.dataset.selectWord);
          else this.selectedWords.delete(item.dataset.selectWord);
          this.updateBatch(this.filteredLibrary());
        };
        this.el("vocab-select-filtered").onchange = (event) => {
          this.selectedWords = new Set(event.target.checked ? this.filteredLibrary().map((row) => core.wordKey(row.term)) : []);
          this.renderLibraryRows();
        };
        const selected = () => this.filteredLibrary().filter((row) => this.selectedWords.has(core.wordKey(row.term)));
        this.el("vocab-batch-apply").onclick = () => {
          try {
            const tags = core.tagsFromInput(this.el("vocab-batch-tag").value);
            if (!tags.length) { this.notice("请输入要添加的标签。"); return; }
            const updates = selected().map((row) => [row, core.normalizeTags([...(row.tags || []), ...tags], true)]);
            for (const [row, updated] of updates) {
              if (JSON.stringify(row.tags || []) === JSON.stringify(updated)) continue;
              row.tags = updated;
              row.updated_at = Math.max(Date.now() / 1000, (row.updated_at || 0) + .001);
            }
            this.wordsChanged("已批量打标。");
          } catch (error) { this.notice(error.message); }
        };
        this.el("vocab-batch-export").onclick = () => {
          const rows = selected().map((row) => scores.projectWord(this.study, row));
          if (rows.length) window.VerbaStudyTools.download(window.VerbaStudyTools.wordExport(rows, "tsv", this.libraryPaper), "verba-folio-words.tsv");
        };
        this.el("vocab-batch-delete").onclick = async (event) => {
          const keys = new Set(selected().map((row) => core.wordKey(row.term)));
          if (!keys.size || !await window.VerbaExperience.ask({
            title: "批量删除词卡", message: "删除选中的 " + keys.size + " 张词卡？", trigger: event.currentTarget,
          })) return;
          this.snapshot.vocabulary = this.snapshot.vocabulary.filter((row) => !keys.has(core.wordKey(row.term)));
          this.selectedWords.clear();
          this.loadEditor(null);
          this.wordsChanged("已批量删除词条。");
        };
        for (const [id, mode] of [["vocab-tag-dictate", "dictation"], ["vocab-tag-quick", "quick-flash"]]) {
          this.el(id).onclick = () => {
            const rows = this.filteredLibrary();
            if (!this.libraryTag || !rows.length) return;
            this.practiceTag = this.libraryTag;
            this.practicePaper = this.libraryPaper;
            this.library = false;
            this.setMode(mode, rows.slice(0, core.CHAPTER_SIZE));
          };
        }
      },

      updateBatch(rows) {
        const selecting = Boolean(this.selectingWords);
        const toggle = this.el("vocab-multiselect");
        toggle.setAttribute("aria-pressed", String(selecting));
        toggle.textContent = selecting ? "退出多选" : "多选";
        this.root.querySelector(".vocab-selection").hidden = !selecting;
        if (this.selectedWords.size) {
          const keys = new Set(rows.map((row) => core.wordKey(row.term)));
          for (const key of this.selectedWords) if (!keys.has(key)) this.selectedWords.delete(key);
        }
        const count = this.selectedWords.size;
        const all = this.el("vocab-select-filtered");
        all.disabled = !rows.length;
        all.checked = Boolean(count && count === rows.length);
        all.indeterminate = Boolean(count && count < rows.length);
        this.el("vocab-batch-count").textContent = count ? "已选 " + count : "";
        this.root.querySelector(".vocab-batch").hidden = !count;
        this.root.querySelector(".vocab-tag-actions").hidden = !this.libraryTag || !rows.length;
        for (const id of ["vocab-batch-apply", "vocab-batch-export", "vocab-batch-delete"]) this.el(id).disabled = !count;
        for (const id of ["vocab-tag-dictate", "vocab-tag-quick"]) this.el(id).disabled = !rows.length || !this.libraryTag;
      },

      renderLibraryRows(keepActions = false) {
        clearTimeout(this.librarySearchTimer);
        const tagPicker = this.el("vocab-library-tag");
        const { tags } = this.personalIndex();
        if (!tags.includes(this.libraryTag)) this.libraryTag = "";
        if (JSON.stringify(tags) !== tagPicker.dataset.tags) {
          tagPicker.replaceChildren(new Option("全部标签", ""), ...tags.map((tag) => new Option(tag, tag)));
          tagPicker.dataset.tags = JSON.stringify(tags);
        }
        tagPicker.value = this.libraryTag;
        const rows = this.filteredLibrary();
        this.updateBatch(rows);
        const pages = Math.max(1, Math.ceil(rows.length / LIBRARY_PAGE_SIZE));
        this.libraryPage = Math.max(0, Math.min(this.libraryPage, pages - 1));
        const offset = this.libraryPage * LIBRARY_PAGE_SIZE;
        const e = this.escape;
        const now = Date.now();
        const list = this.el("vocab-library-results");
        // Filtering may finish after the learner has already opened a matching card's menu.
        const expanded = keepActions ? new Set(Array.from(list.querySelectorAll(".word-actions[open] [data-vocab-card]"),
          node => node.dataset.vocabCard)) : null;
        const active = document.activeElement;
        const focused = keepActions && list.contains(active)
          ? active.closest(".word-actions")?.querySelector("[data-vocab-card]")?.dataset.vocabCard : null;
        list.innerHTML = rows.length ? rows.slice(offset, offset + LIBRARY_PAGE_SIZE).map((card) => {
          const due = Number(card.due || 0) * 1000;
          const when = !Number.isFinite(due) || due <= now ? "现在可复习" : "下次复习 " + dueFormat.format(due);
          const wrong = scores.projectWord(this.study, card).wrong_count || 0;
          const key = e(core.wordKey(card.term));
          const title = `<strong>${e(card.term)}</strong>`;
          return `<li><div>${this.selectingWords ? `<label><input type="checkbox" data-select-word="${key}"
            aria-label="选择 ${e(card.term)}" ${this.selectedWords.has(core.wordKey(card.term)) ? "checked" : ""}> ${title}</label>` : title}
            <p>${e(card.meaning || "待补释义")}</p>
            ${card.tags?.length ? `<p class="vocab-card-tags">${card.tags.map(e).join(" · ")}</p>` : ""}
            <span class="muted">${wrong ? `错 ${wrong} 次 · ` : ""}${e(when)}</span></div>
            <details class="word-actions"${expanded?.has(core.wordKey(card.term)) ? " open" : ""}><summary aria-label="${e(card.term)} 的操作">•••</summary>
            <div class="row"><button class="btn-quiet" data-action="edit" data-vocab-card="${key}">编辑</button>
            <button class="btn-quiet" data-action="delete" data-vocab-card="${key}">删除</button></div></details></li>`;
        }).join("") : '<li class="muted">没有匹配的词条。清除筛选，或在原文中选词加入词本。</li>';
        this.el("vocab-library-count").textContent = `共 ${rows.length} 词 · 第 ${this.libraryPage + 1} / ${pages} 页`;
        if (focused) {
          const button = Array.from(list.querySelectorAll("[data-vocab-card]")).find(node =>
            node.dataset.vocabCard === focused && node.dataset.action === (active.dataset.action || "edit"));
          (active.dataset.action ? button : button?.closest("details")?.querySelector("summary"))?.focus({ preventScroll: true });
        }
        this.el("vocab-library-prev").disabled = this.libraryPage === 0;
        this.el("vocab-library-next").disabled = this.libraryPage >= pages - 1;
      },
    };
  }
  root.VerbaVocabLibrary = { methods };
})(typeof window === "undefined" ? globalThis : window);
