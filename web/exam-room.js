// A modal exam has its own renderer. No training widget, transcript or correction enters the exam DOM.
(function(root) {
  "use strict";
  const K = root.ExamKit, h = K.html;
  const checkpoint = "verba-folio-exam-v1";
  const now = () => Date.now()/1000;
  const clock = seconds => Math.floor(seconds/60)+":"+String(Math.floor(seconds%60)).padStart(2,"0");
  function read() {
    try { return JSON.parse(localStorage.getItem(checkpoint)); } catch { return null; }
  }
  let active = false;
  function dialog(title) {
    const el = document.createElement("dialog");
    el.setAttribute("aria-label",title);
    el.className = "exam-dialog";
    document.body.append(el);
    el.addEventListener("close", () => el.remove());
    el.showModal();
    return el;
  }
  // Keep a second tab from overwriting a live draft or granting another listening pass.
  let blocked;
  function waitForOtherTab(env, missing) {
    if (blocked?.open) return;
    document.body.setAttribute("data-in-exam","");
    env.suspend();
    blocked = dialog(missing ? "模考原卷未缓存" : "模考进行中");
    blocked.innerHTML = (missing ?
      '<h2>暂时无法读取原卷</h2><p>本机已保留 '+h(missing.paper_key)+' 的作答，计时仍在继续。请恢复网络或原卷后重试。</p>' :
      '<h2>另一标签页正在模考</h2><p>请回到原标签页继续。若已关闭原页，请重新载入断点。</p>') +
      '<button class="btn-primary">重新载入断点</button>';
    blocked.oncancel = event => event.preventDefault();
    blocked.querySelector("button").onclick = () => location.reload();
    const finish = event => {
      if (event.key !== checkpoint || event.newValue) return;
      window.removeEventListener("storage", finish);
      document.body.removeAttribute("data-in-exam");
      blocked.close();
      env.refresh();
    };
    window.addEventListener("storage", finish);
    if (missing) {
      const discard = document.createElement("button");
      discard.className = "btn-quiet";
      discard.textContent = "放弃本次模考";
      const remove = lock => {
        if (!lock || read()?.id !== missing.id) {
          blocked.querySelector("p").textContent = "断点已变化或另一标签页正在作答，请重新载入。";
          return;
        }
        if (!confirm("确认放弃本次模考并删除未交卷的作答？")) return;
        localStorage.removeItem(checkpoint);
        finish({key:checkpoint});
      };
      discard.onclick = () => navigator.locks ?
        navigator.locks.request(checkpoint,{ifAvailable:true},remove) : remove(true);
      blocked.append(discard);
    }
  }
  function watch(event, env) {
    if (event.key === checkpoint && !event.oldValue && event.newValue && !active && read()) waitForOtherTab(env);
  }
  function open(paper, env, previous = null) {
    if (active || blocked?.open) return;
    if (previous || !navigator.locks) return enter(paper,env,previous);
    return navigator.locks.request(checkpoint, { ifAvailable:true }, lock => {
      if (!lock) return waitForOtherTab(env);
      const room = enter(paper,env,null);
      if (room?.open && active) return new Promise(resolve => {
        room.addEventListener("close",resolve,{once:true});
        room.addEventListener("submitted",resolve,{once:true});
      });
    });
  }
  function enter(paper,env,previous) {
    const saved = read();
    if (!previous && saved && saved.paper_key !== paper.paper_key) {
      env.showToast("请先继续全真模考 · "+saved.paper_key);
      return;
    }
    if (!previous && !saved && !K.complete(paper)) {
      env.showToast("本卷材料不全，请换一套含全部题型的真题，或使用自由研习。");
      return;
    }
    const plan = K.stages(paper.exam);
    if (!previous && !saved && !confirm(paper.title+"\n"+plan.map(([name,t]) => name+" "+t/60+" 分钟").join(" · ")+
        (paper.exam === "kaoyan" ? (K.objective(paper,{},true)<60 ? "\n早年试卷仅按已收录客观题计分。" : "") :
          "\n听力限一次，请先缓存本卷听力或准备本地音频。")+"\n离开仍计时，到时自动交卷。确认开始全真模考？")) return;
    const s = previous || saved || K.start(paper,crypto.randomUUID?.() || Date.now()+"-"+Math.random(),now());
    if (saved && !previous) s.resumed = true;
    const ui = dialog("全真模考");
    const find = sel => ui.querySelector(sel);
    let timer, audio, audioUrl, part, report = previous;
    function stop() {
      if (audio) { audio.pause(); audio.removeAttribute("src"); audio.load(); audio = null; }
      if (audioUrl) URL.revokeObjectURL(audioUrl);
      audioUrl = "";
    }
    function save() {
      try { localStorage.setItem(checkpoint,JSON.stringify(s)); return true; }
      catch {
        const warning = find("[data-warning]");
        if (warning) warning.textContent = "无法保存断点，请检查浏览器存储空间，暂勿关闭。";
        return false;
      }
    }
    function close() {
      clearInterval(timer);
      stop();
      active = false;
      document.body.removeAttribute("data-in-exam");
      ui.close();
      env.refresh();
    }
    ui.oncancel = e => { e.preventDefault(); if (report) close(); };
    function grade() {
      if (report) return;
      clearInterval(timer);
      stop();
      save();
      const stamp = now();
      const records = env.state.webRecords;
      records.examSims ||= [];
      report = records.examSims.find(r => r.id === s.id);
      if (!report) {
        const {phase, since, played, ...result} = s;
        report = {...result, objective: K.objective(paper,s.answers), submitted_at:stamp, updated_at:stamp};
        for (const q of paper.questions) env.recordAnswer({...q,paper_key:paper.paper_key},s.answers[q.uid] || "",true,s.id);
        records.examSims.push(report);
      }
      try {
        env.saveState();
        localStorage.removeItem(checkpoint);
      } catch {
        report = null;
        ui.innerHTML = '<p>成绩尚未保存，请清理浏览器空间后重试。</p><button class="btn-primary">重试保存</button>';
        find("button").onclick = () => { report = null; grade(); };
        return;
      }
      active = false;
      document.body.removeAttribute("data-in-exam");
      ui.dispatchEvent(new Event("submitted"));
      review();
    }
    function tick(early = false) {
      if (!active || report) return false;
      const time = now(), phase = s.phase;
      if (K.advance(s,time,early)) { grade(); return false; }
      if (s.phase !== phase) { stop(); part = null; draw(); save(); return false; }
      const left = Math.ceil(K.remaining(s,time));
      find("time").textContent = plan[s.phase][0]+" · "+clock(left);
      if (left <= 300 && s.phase === plan.length-1 && !s.warned) {
        s.warned = true;
        find("[data-warning]").textContent = "距交卷不足 5 分钟，请检查答题卡。";
        save();
      }
      return true;
    }
    function play() {
      if (!tick() || !audioUrl || !K.consume(s,now())) return;
      const control = find("[data-play]");
      control.disabled = true;
      if (!save()) { s.played = false; control.disabled = false; return; }
      const player = audio = new Audio(audioUrl);
      player.disableRemotePlayback = true;
      let heard = false;
      player.onplaying = () => { heard = true; control.textContent = "正在播放 · 仅此一次"; find("[data-file]")?.parentElement.remove(); };
      player.onended = () => { control.textContent = "已播放"; stop(); };
      player.onratechange = () => { if (player.playbackRate !== 1) player.playbackRate = 1; };
      let position = 0;
      player.ontimeupdate = () => { if (!player.seeking) position = player.currentTime; };
      player.onseeking = () => { if (Math.abs(player.currentTime-position) > .1) player.currentTime = position; };
      player.play().catch(() => {
        if (audio !== player || heard) return;
        s.played = false;
        save();
        control.textContent = "未能播放，请重新选择音频";
        control.disabled = false;
      });
    }
    function audioControl() {
      const input = find("[data-file]"), playButton = find("[data-play]");
      if (s.played) return;
      const attach = blob => {
        if (!playButton.isConnected || s.played || !blob) return;
        if (audioUrl) URL.revokeObjectURL(audioUrl);
        audioUrl = URL.createObjectURL(blob);
        playButton.disabled = false;
        playButton.textContent = "播放听力 · 限一次";
      };
      input.onchange = () => attach(input.files[0]);
      root.VerbaListening.examRecording(paper).then(blob => { if (!audioUrl) attach(blob); }).catch(() => {});
      playButton.onclick = play;
    }
    function draw() {
      const phase = s.phase;
      const listening = paper.exam !== "kaoyan" && phase === 1;
      const parts = paper.sections.filter(p => K.allowed(paper.exam,phase,p.type));
      if (!parts.includes(part)) part = parts[0];
      const questions = paper.questions.filter(q => q.section_id === part.id);
      const tasks = paper.tasks.filter(q => q.section_id === part.id);
      const images = list => (list || []).filter(url => /^\.\/content\/images\/[\w.-]+$/.test(url))
        .map(url => `<img alt="题图" src="${h(url)}">`).join("");
      const final = phase === plan.length-1;
      ui.innerHTML = `<div class="exam-bar">
        <div class="row space-between"><strong>全真模考 · ${h(paper.title)}</strong>
        <time class="mono"></time><button class="btn-primary" data-next>${final ? "交卷" : "提前进入下一阶段"}</button></div>
        <div class="row">${parts.map((p,i) => `<button data-part="${i}" class="btn-secondary" aria-pressed="${p === part}">${h(p.title)}</button>`).join("")}</div>
        <div role="status" data-warning>${s.warned ? "距交卷不足 5 分钟" : ""}</div>
        ${listening ? `<div class="row"><button data-play disabled class="btn-primary">${s.played ? "已使用播放机会" : "请选取音频或等待缓存"}</button>
          ${s.played ? "" : '<label>本地录音 <input data-file type="file" accept="audio/*"></label>'}</div>` : ""}</div>
        <div class="exam-columns">${part.passages?.length ? `<section class="exam-material">${part.passages.map(([a,b,imgs]) =>
          `<p>${h(paper.passage.slice(a,b))}</p>${images(imgs)}`).join("")}</section>` : ""}
        <section class="exam-items">${questions.map((q,i) => `<fieldset><legend>${h(q.q_no)}. ${h(q.stem)}</legend>
          ${q.options.map(o => `<label><input type="radio" data-i="${i}" name="q${i}" value="${h(o[0])}" ${s.answers[q.uid]===o[0]?"checked":""}> ${h(o)}</label>`).join("")}</fieldset>`).join("")}
        ${tasks.map((q,i) => `<label class="exam-prompt">${h(q.prompt)}${images(q.images)}
          <textarea class="input-control" data-task="${i}" spellcheck="false" autocorrect="off" maxlength="30000">${h(s.drafts[q.uid] || "")}</textarea></label>`).join("")}</section></div>`;
      ui.scrollTop = 0;
      if (listening) audioControl();
      ui.querySelectorAll("[data-part]").forEach(btn => btn.onclick = () => {
        if (btn.getAttribute("aria-pressed")==="true" || !tick()) return;
        part = parts[Number(btn.dataset.part)]; draw();
      });
      ui.querySelectorAll("[data-i]").forEach(el => el.onchange = () => {
        if (!tick()) return;
        s.answers[questions[el.dataset.i].uid] = el.value; save();
      });
      ui.querySelectorAll("[data-task]").forEach(el => el.oninput = () => {
        if (!tick()) return;
        s.drafts[tasks[el.dataset.task].uid] = el.value; save();
      });
      find("[data-next]").onclick = () => {
        if (tick() && confirm(final ? "确认交卷？未答题目计零分。" : "确认提前结束本阶段？进入下一阶段后不能返回。") && tick()) tick(true);
      };
      tick();
    }

    function review() {
      const out = report;
      const missing = paper.questions.filter(q => q.answer !== out.answers?.[q.uid]);
      const timing = plan.map(([title,limit],i) => title+" "+clock(out.used?.[i] || 0)+" / "+clock(limit)).join("　");
      const cap = paper.exam === "kaoyan" ? 100 : 710;
      const max = paper.missing ? "" : " / "+K.objective(paper,{},true);
      const scores = K.breakdown(paper,out).slice(paper.missing ? 2 : 0);
      const drafts = paper.missing ? Object.entries(out.drafts || {}).map(([uid,text]) =>
        "<p>"+h(uid)+"</p><p class=\"exam-text\">"+h(text)+"</p>").join("") : "";
      ui.innerHTML = `<div class="row space-between"><h2>全真模考成绩单</h2><button data-close class="btn-secondary">返回研习</button></div>
        <p>${h(paper.title)} · ${out.resumed ? "中途续考" : "一次完成"}</p>
        <h3>客观题估算分 ${out.objective}${max} · ${out.total == null ? "写译待自评" : "总分估算 "+out.total+" / "+cap}</h3>
        <p>${scores.map(([label,score,max]) => label+" "+(score ?? "待自评")+" / "+max).join("　")}</p>
        <p>实际用时 / 参考用时　${timing}</p><p class="muted">按题型权重估算，非官方等值分。缺题的早年卷只计已收录题目。</p>
        ${paper.missing ? '<p role="status">原卷尚未缓存，可先核对草稿和自评，缓存后再查看逐题解析。</p>' : ""}
        <details data-assess><summary>${out.total == null ? "补充写译自评" : "调整写译自评"} · 五维各 0–3 分</summary>
        ${drafts}
        ${["writing","translation"].map(type => `<h3>${type==="writing"?"写作":"翻译"}</h3>
        ${paper.tasks.filter(q=>q.type===type).map(q => `<p>${h(q.prompt)}</p><p class="exam-text">${h(out.drafts?.[q.uid] || "未作答")}</p>
        <details><summary>参考答案</summary><p>${h(q.reference)}</p></details>`).join("")}
        <div class="row">${K.dimensions.map((d,i) => `<label>${d} <select class="select-control" data-grade="${type}">
          ${[0,1,2,3].map(n=>`<option ${n===out[type]?.[i]?"selected":""}>${n}</option>`).join("")}</select></label>`).join("")}</div>`).join("")}
        <button class="btn-primary" data-score>保存自评并估分</button></details>
        <div data-guide></div>${paper.missing ? "" : "<h3>错题复盘 · "+missing.length+" 题</h3>"}
        ${missing.map(q => `<article class="card"><strong>${h(q.q_no)}. ${h(q.stem)}</strong>
          <p>${q.options.map(h).join("<br>")}</p><p>所选 ${h(out.answers?.[q.uid] || "未答")} · 答案 ${h(q.answer)}</p>
          <p>${h(q.explanation)}</p></article>`).join("")}`;
      find("[data-close]").onclick = close;
      find("[data-score]").onclick = () => {
        const updated = {...out,updated_at:Math.max(now(),out.updated_at+.001)};
        for (const type of ["writing","translation"]) {
          updated[type] = [...ui.querySelectorAll(`[data-grade="${type}"]`)].map(input => Number(input.value));
        }
        updated.total = K.total(updated);
        const records = env.state.webRecords;
        records.examSims = (records.examSims || []).map(r => r.id === out.id ? updated : r);
        try { env.saveState(); }
        catch { find("[data-score]").textContent = "未保存，请检查存储空间后重试"; return; }
        report = updated;
        review();
      };
      env.mountVideo(find("[data-guide]"), paper, null);
      ui.querySelectorAll("article").forEach((node,i) => {
        env.mountMistakeTags(node, missing[i].uid);
        env.mountVideo(node, paper, missing[i]);
      });
      ui.scrollTop = 0;
    }
    if (report) { review(); return; }
    active = true;
    document.body.setAttribute("data-in-exam","");
    env.suspend();
    if (K.advance(s,now())) { grade(); return; }
    draw();
    save();
    if (active) timer = setInterval(() => tick(), 500);
    return ui;
  }

  function chart(parent, env) {
    const box = document.createElement("section");
    box.className = "card";
    box.innerHTML = `<div class="row space-between"><h2 class="card-title">模考成绩曲线</h2>${root.ExamTools.examSelect(env.state.exam)}</div>
      <p class="muted">实线为客观分，虚线为总分。未自评场次仅绘制客观分。</p><div data-chart></div>`;
    parent.append(box);
    const filter = box.querySelector("select");
    const render = () => {
      const rows = (env.state.webRecords.examSims || []).filter(r => r.exam === filter.value).sort((a,b)=>a.submitted_at-b.submitted_at);
      const max = filter.value === "kaoyan" ? 100 : 710;
      const graph = box.querySelector("[data-chart]");
      if (!rows.length) { graph.textContent = "从真题的「全真模考」完成第一场。"; return; }
      const x = i => rows.length === 1 ? 300 : 46+520*i/(rows.length-1);
      const y = score => 186-162*score/max;
      graph.innerHTML = `<svg viewBox="0 0 600 210" role="img" aria-label="历次模考分数" style="width:100%;max-height:260px">
        <path d="M40 24V186H580" stroke="currentColor" fill="none"/><g fill="currentColor"><text x="4" y="28">${max}</text><text x="12" y="190">0</text></g>
        ${["objective","total"].map((field,i) => `<g stroke="var(--${i?"warn":"accent"})" fill="var(--${i?"warn":"accent"})">
          ${rows.map((r,j) => r[field]==null ? "" : `${rows[j-1]?.[field] == null ? "" : `<line x1="${x(j-1)}" y1="${y(rows[j-1][field])}" x2="${x(j)}" y2="${y(r[field])}" stroke-width="2" stroke-dasharray="${i?"6 4":"none"}"/>`}
            <circle cx="${x(j)}" cy="${y(r[field])}" r="4"><title>${h(r.paper_key)} · ${r[field]}</title></circle>`).join("")}</g>`).join("")}</svg>
        <div class="exam-history">${rows.map((r,i) => `<button class="btn-quiet" data-row="${i}">${new Date(r.submitted_at*1000).toLocaleDateString()} · ${h(r.paper_key)} · 客观 ${r.objective} · ${r.total ?? "补充自评"}</button>`).reverse().join("")}</div>`;
      graph.querySelectorAll("button").forEach(btn => btn.onclick = () => env.reopen(rows[btn.dataset.row]));
    };
    filter.onchange = render;
    render();
  }
  root.ExamRoom = {open,read,dialog,chart,watch,missingPaper:waitForOtherTab,active:()=>active || !!blocked?.open};
})(globalThis);
