// Checkpoints stay local. Only submitted scorecards cross devices.
(function(root) {
  "use strict";
  const exams = { cet4: "四级", cet6: "六级", kaoyan: "考研" };
  const dimensions = ["审题切题", "结构连贯", "词汇丰富", "句式多样", "语法准确"];
  const stages = exam => exam === "kaoyan" ? [["整卷", 10800]] :
    [["写作", 1800], ["听力", exam === "cet4" ? 1500 : 1800], ["阅读与翻译", 4200]];
  const allowed = (exam, phase, type) => phase >= 0 && phase < stages(exam).length &&
    (exam === "kaoyan" || (type === "writing" ? 0 : type === "listening" ? 1 : 2) === phase);
  const complete = paper => {
    if (!Object.hasOwn(exams,paper.exam) || !Array.isArray(paper.sections) ||
        !Array.isArray(paper.questions) || !Array.isArray(paper.tasks)) return false;
    const parts = new Map(paper.sections.map(p => [p.id,p.type]));
    if (paper.tasks.some(t => parts.get(t.section_id) !== t.type) ||
        paper.questions.some(q => parts.get(q.section_id) !== q.section || !q.options?.length || !q.answer)) return false;
    const types = new Set(paper.tasks.map(task => task.type));
    const count = type => paper.questions.filter(q => q.section === type).length;
    return types.has("writing") && types.has("translation") && (paper.exam === "kaoyan" ? count("reading1") > 0 :
      Boolean(paper.listening_file || paper.audio_url) && count("listening") === 25 && count("cloze") === 10 &&
      count("matching") === 10 && count("reading1") + count("reading2") === 10);
  };
  function start(paper, id, now) {
    return { id, exam: paper.exam, paper_key: paper.paper_key, phase: 0, since: now,
      used: [], answers: {}, drafts: {}, played: false, resumed: false };
  }
  function remaining(s, now) {
    const limit = stages(s.exam)[s.phase]?.[1] || 0;
    return Math.max(0, limit - Math.max(0, now - s.since));
  }
  function advance(s, now, early = false) {
    const plan = stages(s.exam);
    while (s.phase < plan.length && (early || remaining(s, now) <= 0)) {
      const elapsed = plan[s.phase][1] - remaining(s, now);
      s.used.push(Math.round(elapsed));
      s.since += elapsed;
      s.phase++;
      early = false;
    }
    return s.phase === plan.length;
  }
  function consume(s, now) {
    if (s.played || !allowed(s.exam, s.phase, "listening") || s.exam === "kaoyan" || remaining(s, now) <= 0) return false;
    return (s.played = true);
  }
  function objective(paper, answers, full = false) {
    let hundredths = 0, audio = 0;
    for (const q of paper.questions) {
      const t = q.section;
      if (t === "listening") audio++;
      if (!full && (!q.answer || q.answer !== answers[q.uid])) continue;
      if (paper.exam === "kaoyan") hundredths += t === "cloze" ? 50 : 200;
      else hundredths += t === "cloze" ? 355 : (t === "listening" && audio <= 15) || t === "matching" ? 710 : 1420;
    }
    return hundredths / 100;
  }
  function assessed(row) {
    const graduate = row.exam === "kaoyan";
    const translation = graduate ? (row.paper_key.endsWith("-2") ? 1500 : 1000) : 10650;
    const writing = graduate ? 4000 - translation : 10650;
    const weighted = (scores, cap) => Array.isArray(scores) && scores.length === 5 &&
      scores.every(n => Number.isInteger(n) && n >= 0 && n <= 3) ?
      scores.reduce((s,x) => s+x,0) * cap : null;
    return [["写作",weighted(row.writing,writing),writing],["翻译",weighted(row.translation,translation),translation]];
  }
  function total(row) {
    const parts = assessed(row);
    if (parts.some(([,score])=>score == null)) return undefined;
    return (Math.round(row.objective*100) + Math.round((parts[0][1]+parts[1][1])/15))/100;
  }
  function breakdown(paper, row) {
    const grad = paper.exam === "kaoyan";
    const first = grad ? "cloze" : "listening";
    const rows = [grad ? "完形" : "听力", "阅读"].map((title, i) => {
      const section = {...paper, questions:paper.questions.filter(q => (q.section===first) === (i===0))};
      return [title, objective(section,row.answers || {}), objective(section,{},true)];
    });
    return rows.concat(assessed(row).map(([title,value,cap]) =>
      [title, value == null ? null : Math.round(value/15)/100, cap/100]));
  }
  const key = t => t.trim().toLowerCase();
  const mastered = row => Number(row.stage || 0) >= 3 || row.mastered === true || row.cleared === true;
  function knownWords(cards, cleared = {}) {
    const known = new Set(cards.filter(mastered).map(c => key(c.term)));
    for (const [term, flag] of Object.entries(cleared)) if (flag?.value === true) known.add(key(term));
    return known;
  }
  function frequency(rows, cards, years, minimum, unknown, nowYear = new Date().getFullYear(), cleared) {
    const known = knownWords(cards, cleared);
    return rows.flatMap(r => {
      if (unknown && known.has(key(r.term))) return [];
      const dates = Object.keys(r.years).filter(d => !years || (+d.slice(0,4) > nowYear - years && +d.slice(0,4) <= nowYear)).sort().reverse();
      const count = dates.reduce((n,d) => n + r.years[d], 0);
      return count >= Math.max(1, minimum) ? [{ ...r, dates, count }] : [];
    }).sort((a,b) => b.count - a.count || (a.term < b.term ? -1 : 1));
  }
  // Frequency cards use a synthetic context id, also in older backups. Resolve it only when opened.
  function sourceUid(paper, sentence) {
    const normalized = text => String(text || "").replace(/\s+/g, " ").trim();
    const needle = normalized(sentence).replace(/^…|…$/g, "").trim();
    if (!needle) return "";
    const contains = text => normalized(text).includes(needle);
    const items = [...(paper.questions || []), ...(paper.tasks || [])];
    const exact = items.find(q => contains(q.stem || q.prompt) || q.options?.some(contains));
    if (exact) return exact.uid;
    const part = paper.sections?.find(p => p.type === "listening" ? contains(paper.transcript) :
      p.passages?.some(([start,end]) => contains(paper.passage?.slice(start,end))));
    return part ? items.find(q => q.section_id === part.id)?.uid || "" : "";
  }
  function book(rows, limit) {
    return rows.slice(0, limit).map(({term, meaning, usphone, ukphone}) => ({name: term, trans: [meaning], usphone, ukphone}));
  }
  const html = text => String(text ?? "").replace(/[&<>"']/g, c => ({
    "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;",
  })[c]);
  const field = value => String(value ?? "").replace(/[\u0000-\u001f]+/g," ").trim()
    .replace(/^[=+\-@]/, c => "'" + c);
  const tsv = rows => rows.map(row => row.map(field).join("\t")).join("\n") + "\n";
  function anki(cards, entries, records, extra = ["example","frequency","note"], nativeNotes = []) {
    const index = new Map(entries.map(r => [key(r.term), r]));
    const notes = new Map(nativeNotes.map(r => [r.uid,r.text]));
    for (const r of records.notes || []) notes.set(r.uid || r.paper_key, r.note);
    return tsv([["Word","Meaning","Phonetic","Tags",...extra], ...cards.map(c => {
      const e = index.get(key(c.term)), context = c.contexts?.[0];
      const data = { example: e?.example || context?.sentence, frequency: e && "考频_" + e.count,
        note: c.note || c.contexts?.map(s => s.note || notes.get(s.uid) || notes.get(s.paper_key)).find(Boolean) || notes.get(e?.paper_key) };
      return [c.term, c.meaning, c.usphone || c.ukphone, (c.tags || []).join(" "), ...extra.map(k => data[k])];
    })]);
  }
  const examOf = key => key?.startsWith("cet4-") ? "cet4" : key?.includes("kaoyan") ? "kaoyan" : "cet6";
  function sheet({records, wrong, entries, cards, exam, days, modules, solutions, tasks = [], papers = [], cleared, now = Date.now()/1000}) {
    const groups = [];
    const group = (title, rows) => { if (rows.length) groups.push({title, rows}); };
    const recent = t => !days || Number(t) >= now - days * 86400;
    const matches = row => (row.exam || examOf(row.paper_key)) === exam;
    if (modules.includes("wrong")) {
      const last = new Map();
      for (const a of records.attempts || []) if (!a.is_correct) last.set(a.uid, Math.max(a.submitted_at, last.get(a.uid) || 0));
      const bank = new Map(papers.map(p => [p.paper_key,p]));
      const shown = new Set(), rows = [];
      const selected = wrong.filter(q => !q.resolved && matches(q) &&
        recent(Math.max(last.get(q.uid) || 0, q.updated_at || 0)))
        .sort((a,b) => String(a.paper_key).localeCompare(String(b.paper_key)) || a.q_no - b.q_no);
      for (const q of selected) {
        const paper = bank.get(q.paper_key);
        const part = paper?.sections?.find(p => p.id === q.section_id);
        const listening = q.section === "listening";
        const material = listening ? (solutions ? paper?.transcript : "") :
          part?.passages?.map(([start,end,,visible]) => paper.passage.slice(start, visible ?? end)).join("\n\n");
        const id = q.paper_key + ":" + q.section_id;
        if (material && !shown.has(id)) {
          rows.push([q.paper_key + " · " + (listening ? "听力原文" : part.title || "阅读材料"), material]);
          shown.add(id);
        }
        rows.push([q.paper_key + " · " + q.q_no, q.stem, ...(q.options || []),
          ...(solutions ? ["答案 " + q.answer, q.explanation] : ["我的选择 ______"])]);
      }
      group("待攻克错题", rows);
    }
    if (modules.includes("highlights")) group("长难句与札记", (records.highlights || [])
      .filter(h => !h.deleted && matches(h) && recent(h.updated_at))
      .map(h => [({yellow:"黄", green:"绿", blue:"蓝"})[h.color]+" · "+h.paper_key,h.text,solutions ? h.note : "札记 ____________________"]));
    if (modules.includes("words")) {
      const source = new Map(entries.map(e => [key(e.term), e]));
      const known = knownWords(cards, cleared);
      const rows = new Map();
      for (const c of cards) {
        const k = key(c.term);
        if (!known.has(k) && (source.has(k) || c.contexts?.some(matches) || c.exam === exam) &&
            recent(Math.max(c.updated_at || 0, c.added_at || 0, c.reviewed_at || 0))) rows.set(k,c);
      }
      if (!days) for (const e of entries.filter(e => !known.has(key(e.term))).slice(0,50)) {
        if (!rows.has(key(e.term))) rows.set(key(e.term), e);
      }
      group("生词与高频词", [...rows.values()].map(c => {
        const e = source.get(key(c.term));
        return [c.term, c.usphone || c.ukphone || e?.usphone, solutions ? c.meaning || e?.meaning : "释义 __________",
          e?.example || c.contexts?.find(matches)?.sentence, e?.paper_key || c.contexts?.find(matches)?.paper_key];
      }));
    }
    const prompts = new Map(tasks.map(t=>[t.uid,t.prompt]));
    if (modules.includes("writing")) group("写译润色与复盘", (records.compositions || [])
      .filter(r => matches(r) && recent(r.updated_at) && r.selfScore >= 10)
      .sort((a,b) => b.updated_at - a.updated_at)
      .map(r => [r.paper_key+" · "+(r.type === "writing" ? "写作" : "翻译"),
        r.customPrompt || r.prompt || prompts.get(r.uid) || r.uid, ...(solutions ? [r.revisions?.at(-1)?.text || r.draft,
          dimensions.map((d,i) => d+" "+(r.rubric?.[i] ?? "—")).join(" · "), r.reflection] : ["重写 ____________________"])]));
    if (solutions && modules.includes("wrong") && records.mistakeTags) {
      const selected = new Set(wrong.filter(q => !q.resolved && matches(q)).map(q => q.uid));
      const tips = root.VerbaMistakeTags.top(records, row => selected.has(row.uid) && recent(row.updated_at / 1000));
      group("错因复盘 · 防坑重点 Top 3", tips.map(item => [item.label + " · " + item.count + " 题", item.tip]));
    }
    return groups;
  }
  function render(groups, format) {
    const md = t => html(t).replace(/[\\*_#\[\]()\x60!|~]/g, "\\$&").replace(/\r?\n/g, "  \n");
    if (format === "md") return "# 考前速记册\n\n" + groups.map(g => "## "+g.title+"\n\n"+
      g.rows.map(row => row.filter(Boolean).map(md).join("  \n")).join("\n\n")).join("\n\n");
    return groups.map(g => "<h2>"+html(g.title)+"</h2>"+g.rows.map(([title,...rest]) => {
      const tone = g.title === "长难句与札记" && ({"黄":"yellow","绿":"green","蓝":"blue"})[title[0]];
      const mark = tone ? ' class="excerpt '+tone+'"' : "";
      return "<article"+mark+"><strong>"+html(title)+"</strong><p>"+rest.filter(Boolean).map(html).join("<br>")+"</p></article>";
    }).join("")).join("");
  }
  root.ExamKit = { exams, dimensions, stages, allowed, complete, start, remaining, advance, consume, objective,
    total, breakdown, knownWords, frequency, sourceUid, book, html, field, tsv, anki, sheet, render, examOf };
})(globalThis);
