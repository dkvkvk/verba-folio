(function(root) {
  "use strict";
  const K = root.ExamKit, h = K.html;
  let index;
  function load() {
    return index ||= fetch("./exam-freq.json").then(r => {
      if (!r.ok) throw new Error("请联网一次，缓存真题词频索引。");
      return r.json();
    }).catch(e => { index = null; throw e; });
  }
  function examSelect(selected) {
    return `<select data-exam class="select-control" aria-label="考试类别">${Object.entries(K.exams)
      .map(([value,text])=>`<option value="${value}" ${selected===value?"selected":""}>${text}</option>`).join("")}</select>`;
  }
  const options = (items, name) => Object.entries(items).map(([key,label]) =>
    `<label><input type="checkbox" name="${name}" value="${key}" checked> ${label}</label>`).join("");
  const checked = (box,name) => [...box.querySelectorAll(`input[name="${name}"]:checked`)].map(el=>el.value);
  function panel(title, body) {
    const box = root.ExamRoom.dialog(title);
    box.innerHTML = `<div class="row space-between"><h2>${title}</h2><button class="btn-quiet" data-close>关闭</button></div>${body}<p role="status"></p>`;
    box.querySelector("[data-close]").onclick = () => box.close();
    return box;
  }
  function frequency(page, exam) {
    const box = panel("真题高频词",`<div class="row">${examSelect(exam)}
      <select data-years aria-label="年份窗口" class="select-control"><option value="0">全部年份</option><option value="3">近 3 年</option><option value="5">近 5 年</option></select>
      <label>最低考频 <input data-min type="number" min="1" max="9999" value="1" class="input-control"></label>
      <label><input type="checkbox" checked data-new> 仅看我未掌握的词</label></div>
      <div class="row"><select data-limit class="select-control" aria-label="词数">${[50,100,200].map(n=>`<option value="${n}">Top ${n}</option>`).join("")}</select>
        <button data-book class="btn-primary" disabled>生成专属高频词书</button><button data-add class="btn-secondary" disabled>批量收入生词本</button></div>
      <p data-count></p><div data-entries></div><button class="btn-quiet" data-more hidden>显示更多</button>`);
    const el = key => box.querySelector("[data-"+key+"]");
    const status = box.querySelector("[role=status]");
    status.textContent = "读取本地索引…";
    load().then(data => {
      let rows, shown;
      const pick = () => rows.slice(0,Number(el("limit").value));
      function more() {
        const chunk = rows.slice(shown,shown+30);
        el("entries").insertAdjacentHTML("beforeend",chunk.map(r => `<article class="card">
          <div class="row space-between"><strong>${h(r.term)}　${h(r.usphone || r.ukphone)}</strong><span>考过 ${r.count} 次</span></div>
          <div>${h(r.meaning)}</div><p class="exam-text">${h(r.example)}</p><small>${h(r.paper_key)} · ${h(r.dates.join(" · "))}</small>
          </article>`).join(""));
        shown += chunk.length;
        el("more").hidden = shown >= rows.length;
      }
      function filter() {
        status.textContent = "";
        rows = K.frequency(data[el("exam").value],page.snapshot.vocabulary,Number(el("years").value),Number(el("min").value),el("new").checked,undefined,page.study.cleared);
        el("count").textContent = rows.length+" 词符合 · 将选取前 "+pick().length+" 词";
        el("book").disabled = el("add").disabled = !rows.length;
        shown = 0;
        el("entries").replaceChildren();
        more();
      }
      box.oninput = filter;
      el("more").onclick = more;
      el("book").onclick = async () => {
        try {
          const words = K.book(rows,Number(el("limit").value));
          const name = K.exams[el("exam").value]+" · 真题高频 "+words.length;
          const result = await root.VerbaDicts.importFile(new File([JSON.stringify(words)],name+".json"));
          if (!box.open) return;
          root.VerbaVocabStudy.registerLocal(page.study, result.book);
          box.close();
          page.activateBook(result.book,result);
        } catch (err) { status.textContent = err.message; }
      };
      el("add").onclick = () => {
        const selected = pick();
        const cards = page.snapshot.vocabulary;
        root.VerbaVocabPage.addWords(cards,selected.map(r=>({...r,contexts:[{
          uid:r.paper_key+":freq:"+r.term, paper_key:r.paper_key, title:r.year+" · 真题高频词",sentence:r.example}]})));
        const words = new Set(selected.map(r=>r.term));
        const known = K.knownWords(cards,page.study.cleared);
        for (const card of cards) if (words.has(card.term.toLowerCase())) {
          card.tags = root.VerbaVocabCore.normalizeTags([...(card.tags || []), known.has(card.term.toLowerCase())?"真题高频":"高频未掌握"]);
          card.updated_at = Math.max(Date.now()/1000,(card.updated_at || 0)+.001);
        }
        page.save();
        page.refreshPersonal();
        filter();
        status.textContent = "已收入 "+selected.length+" 词，保留已有复习进度。";
        status.scrollIntoView({block:"nearest"});
      };
      filter();
    }).catch(error => { status.textContent = error.message; });
  }
  function anki(rows, state) {
    const box = panel("增强 Anki TSV",`<div class="row">${examSelect(state.exam)}
      ${options({example:"真题原句",frequency:"考频标签",note:"个人笔记"},"extra")}
      <button class="btn-primary" data-save>导出 TSV</button></div>`);
    box.querySelector("[data-save]").onclick = async () => {
      try {
        const extra = checked(box,"extra");
        const data = extra.some(k => k !== "note") ? (await load())[box.querySelector("select").value] : [];
        root.VerbaStudyTools.download(K.anki(rows,data,state.webRecords,extra,state.snapshot.study?.notes),"verba-anki.tsv");
        box.close();
      } catch(e) { box.querySelector("[role=status]").textContent = e.message; }
    };
  }
  function booklet(parent, state, mistakes, papers = () => []) {
    const box = document.createElement("section");
    box.className = "card";
    box.innerHTML = `<h2 class="card-title">考前速记册导出</h2>
      <div class="row">${examSelect(state.exam)}<select class="select-control" data-days aria-label="汇编范围">
      <option value="0">全部</option><option value="7">近 7 天</option><option value="30">近 30 天</option></select>
      <select data-mode class="select-control" aria-label="速记册模式"><option value="test">无答案刷题版</option>
      <option value="review">带解析复盘版</option></select></div>
      <div class="row">${options({wrong:"待攻克错题",highlights:"长难句与札记",words:"生词与高频词",writing:"写译高分稿（≥10）"},"modules")}</div>
      <div class="row"><button class="btn-primary" data-print>打印 / 另存 PDF</button><button class="btn-secondary" data-md>导出 Markdown</button></div><p role="status"></p>`;
    parent.append(box);
    const get = selector => box.querySelector(selector);
    async function output(print) {
      const status = get("[role=status]");
      const exam = get("[data-exam]").value, modules = checked(box,"modules");
      const solutions = get("[data-mode]").value === "review";
      try {
        const entries = modules.includes("words") ? (await load())[exam] : [];
        const records = state.webRecords;
        status.textContent = "";
        const tasks = modules.includes("writing") && records.compositions?.some(r=>r.selfScore>=10)
          ? await fetch("./writing-tasks.json").then(r=>r.json()).catch(()=>[]) : [];
        const native = new Map((state.snapshot.study?.wrong_book || []).map(q=>[q.uid,q]));
        const wrong = modules.includes("wrong") ? mistakes({pending:true,kind:"wrong"}).map(q=>{
          const item = native.get(q.uid);
          return item ? {...q,updated_at:root.VerbaStudyTools.activityTime(item.last_wrong_at || item.updated_at)/1000} : q;
        }) : [];
        if (modules.includes("wrong") && wrong.some(q => !q.stem)) {
          status.textContent = "部分错题未缓存，请先打开对应原卷。";
        }
        const groups = K.sheet({records,tasks,papers:modules.includes("wrong") ? papers() : [],wrong:wrong.filter(q=>q.stem),entries,cards:state.snapshot.vocabulary,
          exam,days:Number(get("[data-days]").value),modules,solutions,cleared:state.snapshot.vocab_study?.cleared});
        if (!groups.length) { status.textContent = "所选范围没有可导出内容，请调整模块或时间。"; return; }
        const title = K.exams[exam]+" · "+get("[data-mode]").selectedOptions[0].textContent;
        if (!print) {
          root.VerbaStudyTools.download(K.render(groups,"md"),title+".md");
          return;
        }
        document.getElementById("exam-print")?.remove();
        const paper = document.createElement("section");
        paper.id = "exam-print";
        paper.innerHTML = "<h1>考前速记册</h1><p>"+h(title)+"</p>"+K.render(groups,"html");
        document.body.append(paper);
        window.addEventListener("afterprint",()=>paper.remove(),{once:true});
        window.print();
      } catch(e) { status.textContent = e.message; }
    }
    get("[data-print]").onclick = () => output(true);
    get("[data-md]").onclick = () => output(false);
  }
  root.ExamTools = {examSelect,frequency,anki,booklet};
})(globalThis);
