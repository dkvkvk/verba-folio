// Listening player shared by built-in and imported workbench papers.
(function (root) {
  "use strict";

  function transcriptSentences(text) {
    const clean = String(text || "").trim();
    if (!clean) return [];
    if (typeof Intl.Segmenter === "function") {
      return [...new Intl.Segmenter("en", { granularity: "sentence" }).segment(clean)].map(({ segment }) => segment.trim()).filter(Boolean);
    }
    return clean.split(/(?<=[.!?])\s+/).filter(Boolean);
  }

  function diffTranscript(expected, typed) {
    const words = (text) => String(text).match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu) || [];
    const key = (word) => word.toLowerCase().replace(/['’]/g, "");
    const gold = words(expected);
    const input = words(typed);
    const a = gold.map(key), b = input.map(key);
    const distance = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
    for (let i = a.length; i >= 0; i--) {
      for (let j = b.length; j >= 0; j--) {
        distance[i][j] = i === a.length ? b.length - j : j === b.length ? a.length - i
          : a[i] === b[j] ? distance[i + 1][j + 1]
          : 1 + Math.min(distance[i + 1][j], distance[i][j + 1], distance[i + 1][j + 1]);
      }
    }
    const rows = [];
    let i = 0, j = 0;
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) rows.push({ kind: "match", expected: gold[i++], typed: input[j++] });
      else if (i < a.length && distance[i][j] === 1 + distance[i + 1][j]) rows.push({ kind: "missing", expected: gold[i++] });
      else if (j < b.length && distance[i][j] === 1 + distance[i][j + 1]) rows.push({ kind: "extra", typed: input[j++] });
      else rows.push({ kind: "spelling", expected: gold[i++], typed: input[j++] });
    }
    return { rows, accuracy: a.length ? Math.max(0, Math.round(100 * (1 - distance[0][0] / a.length))) : b.length ? 0 : 100 };
  }

  function attachDictation(panel, paper, { audio, rate, ready, active, status, collectWord }) {
    const sentences = transcriptSentences(paper.transcript);
    if (!sentences.length) return () => {};
    const form = document.createElement("form");
    form.className = "listening-dictation";
    form.hidden = true;
    form.innerHTML = `
      <div class="row">
        <button type="button" class="btn-quiet" data-line-prev>上一句</button>
        <output data-line-count></output>
        <button type="button" class="btn-quiet" data-line-next>下一句</button>
        <button type="button" class="btn-secondary" data-line-play>播放本句</button>
      </div>
      <textarea class="textarea-control" aria-label="逐句听写输入" maxlength="1600" rows="3"></textarea>
      <button type="submit" class="btn-primary">核对本句</button>
      <div data-line-result aria-live="polite"></div>`;
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "btn-secondary";
    toggle.textContent = "逐句听写";
    toggle.setAttribute("aria-expanded", "false");
    panel.querySelector(".listening-actions").append(toggle);
    panel.append(form);
    const find = (selector) => form.querySelector(selector);
    const entry = find("textarea");
    const result = find("[data-line-result]");
    const drafts = new Map();
    let index = 0, utterance = null;
    const synth = root.speechSynthesis;
    const stop = () => {
      if (utterance) {
        utterance = null;
        synth.cancel();
      }
    };
    const refresh = () => {
      find("[data-line-count]").textContent = `${index + 1} / ${sentences.length}`;
      find("[data-line-prev]").disabled = !index;
      find("[data-line-next]").disabled = index + 1 === sentences.length;
      entry.value = drafts.get(index) || "";
      result.replaceChildren();
    };
    const move = (delta) => {
      stop();
      audio.pause();
      index += delta;
      refresh();
    };
    toggle.onclick = () => {
      form.hidden = !form.hidden;
      toggle.setAttribute("aria-expanded", String(!form.hidden));
      if (form.hidden) stop();
      else entry.focus({ preventScroll: true });
    };
    entry.oninput = () => { drafts.set(index, entry.value); };
    find("[data-line-prev]").onclick = () => move(-1);
    find("[data-line-next]").onclick = () => move(1);
    find("[data-line-play]").onclick = () => {
      stop();
      if (ready()) {
        status.textContent = active() ? "正在播放 A-B 区间。" : "正在播放音频当前位置，可设 A-B 点复读本句。";
        audio.play().catch(() => { status.textContent = "无法播放此音频。"; });
        return;
      }
      const voice = synth?.getVoices().find((item) => item.localService && /^en(?:[-_]|$)/i.test(item.lang));
      if (!voice || typeof root.SpeechSynthesisUtterance !== "function") {
        status.textContent = "当前设备没有可用的离线英语语音，可选择本地音频。";
        return;
      }
      utterance = new root.SpeechSynthesisUtterance(sentences[index]);
      utterance.voice = voice;
      utterance.lang = voice.lang;
      utterance.rate = Number(rate.value);
      const playing = utterance;
      utterance.onend = utterance.onerror = (event) => {
        if (utterance !== playing) return;
        utterance = null;
        status.textContent = event.type === "error" ? "离线语音播放失败。" : "";
      };
      status.textContent = "";
      synth.speak(utterance);
    };
    form.onsubmit = (event) => {
      event.preventDefault();
      const sentence = sentences[index];
      const diff = diffTranscript(sentence, entry.value);
      const summary = document.createElement("p");
      summary.textContent = `本句准确率 ${diff.accuracy}%`;
      const original = document.createElement("p");
      original.textContent = sentence;
      const line = document.createElement("div");
      line.className = "dictation-diff";
      for (const row of diff.rows) {
        const collect = (row.kind === "missing" || row.kind === "spelling") && collectWord;
        const node = document.createElement(collect ? "button" : "span");
        node.dataset.diff = row.kind;
        const label = { match: "", missing: "漏词", extra: "多词", spelling: "拼写偏差" }[row.kind];
        node.textContent = row.kind === "spelling" ? `${label} ${row.typed} → ${row.expected}`
          : [label, row.expected || row.typed].filter(Boolean).join(" ");
        if (collect) {
          node.type = "button";
          node.title = "收入生词本";
          node.onclick = () => { collectWord(row.expected, sentence); node.disabled = true; };
        }
        line.append(node);
      }
      result.replaceChildren(summary, original, line);
    };
    refresh();
    return stop;
  }

  const SOURCE_KEY = "verba-listening-source";
  const PRIORITY_KEY = "verba-listening-preferred-node";
  const DEFAULT_MIRRORS = ["https://gh-proxy.com/", "https://ghfast.top/"];
  const NODE_TIMEOUT = 7500;
  const PRIORITY_TTL = 30 * 60 * 1000;
  const AUDIO_FILE = /^[a-z0-9-]+\.m4a$/;
  let preference;
  let preferred;
  let manifest;

  function readLocal(key) {
    try { return JSON.parse(root.localStorage.getItem(key)); } catch { return null; }
  }

  function storeLocal(key, value) {
    try { root.localStorage.setItem(key, JSON.stringify(value)); } catch {}
  }

  function sourcePattern(input) {
    const value = input.trim();
    const placeholder = "{url}";
    const marker = "verba-release-url-placeholder";
    if (!/^https:\/\/[^/?]+/i.test(value) || /[\s\\#\u0000-\u001f\u007f]/.test(value) || value.includes(marker) ||
        value.slice(8).split(/[/?]/, 1)[0].includes("@")) throw new Error();
    const parts = value.split(placeholder);
    if (parts.length > 2 || /[{}]/.test(parts.join(""))) throw new Error();
    const url = new URL(parts.join(marker));
    if (url.username || url.password || url.host.includes(marker) || url.hash) throw new Error();
    if (parts.length === 1) {
      if (url.search) throw new Error();
      return { pattern: url.href.replace(/\/+$/, "") + "/", template: false, query: false };
    }
    if (!url.href.includes(marker)) throw new Error();
    return { pattern: url.href.replace(marker, placeholder), template: true, query: url.search.includes(marker) };
  }

  function getSource() {
    const saved = preference || readLocal(SOURCE_KEY) || {};
    // Migrate the previous single-mirror setting without dropping that preference.
    const legacy = DEFAULT_MIRRORS[["ghproxy", "ghfast"].indexOf(saved.kind)];
    return { base: typeof saved.base === "string" ? saved.base : "",
      mirrors: Array.isArray(saved.mirrors) ? saved.mirrors
        : [...new Set([legacy, ...DEFAULT_MIRRORS].filter(Boolean))] };
  }

  function buildCandidates(track, settings = getSource(), { defaultBase = "", sameOrigin = true } = {}) {
    if (!track || !AUDIO_FILE.test(track.filename) || !/^https:\/\/github\.com\/[\w./-]+$/.test(track.url)) return [];
    const candidates = [];
    function add(value, custom, label) {
      if (typeof value !== "string" || !value.trim()) return;
      try {
        const { pattern, template, query } = sourcePattern(value);
        const url = template ? pattern.replace("{url}", query ? encodeURIComponent(track.url) : track.url)
          : pattern + (custom ? track.filename : track.url);
        candidates.push({ id: (custom ? "custom:" : "mirror:") + pattern, url, label, priority: true });
      } catch { /* Ignore malformed settings from an older browser session. */ }
    }
    add(settings.base, true, "自定义音频源");
    add(defaultBase, true, "默认音频源");
    if (sameOrigin) candidates.push({ id: "same-origin", url: "./content/audio/" + track.filename, label: "同源音频", priority: true });
    for (const [i, mirror] of (settings.mirrors || DEFAULT_MIRRORS).entries()) add(mirror, false, "镜像 " + (i + 1));
    candidates.push({ id: "release", url: track.url, label: "GitHub Release", priority: true });
    return candidates.filter((candidate, index) => candidates.findIndex((entry) => entry.url === candidate.url) === index);
  }

  function preferCandidate(candidates, saved, now = Date.now()) {
    const index = saved && saved.until > now ? candidates.findIndex(({ id }) => id === saved.id) : -1;
    return index > 0 ? [candidates[index], ...candidates.slice(0, index), ...candidates.slice(index + 1)] : candidates;
  }

  function rememberCandidate(candidate, defaultBase) {
    if (!candidate?.priority) return;
    preferred = { id: candidate.id, until: Date.now() + PRIORITY_TTL, defaultBase };
    storeLocal(PRIORITY_KEY, preferred);
  }

  function createFailover(candidates, { start, exhausted, onPlaying = rememberCandidate,
    schedule = setTimeout, unschedule = clearTimeout, timeout = NODE_TIMEOUT, hasMetadata } = {}) {
    let index = -1;
    let watchdog;
    let closed = false;
    const clear = () => { unschedule(watchdog); watchdog = undefined; };
    function wait(ready = () => false) {
      clear();
      if (!closed && candidates[index]) watchdog = schedule(() => { if (!ready()) next("超时"); }, timeout);
    }
    function next(reason = "") {
      clear();
      if (closed) return;
      const candidate = candidates[++index];
      if (!candidate) { closed = true; exhausted(reason); return; }
      const previous = candidates[index - 1];
      start(candidate, { index: index + 1, total: candidates.length, previous, reason });
      wait(hasMetadata);
    }
    return { start: next, fail: next, wait, ready: clear,
      playing() { clear(); if (!closed) onPlaying(candidates[index]); },
      stop() { closed = true; clear(); } };
  }

  // Kept separate from the shell and paper caches so releases and updates leave saved recordings intact.
  function audioStorage() {
    return root.VerbaCache.open("listening", new URL("./", root.location.href).href);
  }

  function cacheKey(track) {
    return "./content/audio/" + track.filename + "?offline=" + (track.sha256 || track.bytes);
  }

  async function saveAudio(track, src, signal) {
    const response = await fetch(src, { credentials: "omit", signal });
    if (response.status !== 200 || Number(response.headers.get("Content-Length")) > track.bytes || !response.body) throw new Error();
    const reader = response.body.getReader();
    const blocks = [];
    let size = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > track.bytes) { await reader.cancel(); throw new Error(); }
      blocks.push(value);
    }
    if (size !== track.bytes) throw new Error();
    const blob = new Blob(blocks, { type: "audio/mp4" });
    if (root.crypto?.subtle && track.sha256) {
      const digest = await root.crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
      const checksum = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
      if (checksum !== track.sha256) throw new Error();
    }
    const storage = await audioStorage();
    signal.throwIfAborted();
    await storage.put(cacheKey(track), new Response(blob, { headers: { "Content-Type": blob.type, "Content-Length": size } }));
  }

  function loadManifest() {
    if (!manifest) {
      const request = root.navigator?.onLine === false
        ? Promise.resolve(root.caches?.match(new URL("./listening-manifest.json", root.location.href)))
        : fetch("./listening-manifest.json", { signal: AbortSignal.timeout(10000) });
      manifest = request.then((response) => {
        if (!response?.ok) throw new Error("听力目录暂不可用。");
        return response.json();
      }).catch((error) => { manifest = null; throw error; });
    }
    return manifest;
  }

  function sourceMarkup(id) {
    return `<div class="form-grid">
      <label for="${id}-base">自定义 HTTPS 音频源</label>
      <input id="${id}-base" class="input-control" type="text" placeholder="https://audio.example.com/cet/" inputmode="url">
      <label for="${id}-mirrors">GitHub 加速镜像</label>
      <textarea id="${id}-mirrors" class="textarea-control" rows="3" spellcheck="false"
        placeholder="每行填写一个 HTTPS 前缀或 {url} 模板"></textarea>
      <button type="button" id="${id}-save" class="btn-secondary">保存加速源</button>
      <span id="${id}-status" role="status"></span>
    </div>
    <p class="muted">自定义源可填音频目录（自动附加文件名）或含 {url} 的反代模板。镜像按行尝试，可留空。GitHub 代理只适用于公开附件。</p>
    <div class="row"><span id="${id}-usage" role="status">正在读取听力缓存…</span>
      <button type="button" id="${id}-clear" class="btn-quiet" disabled>一键清理听力缓存</button></div>`;
  }

  function bindSource(panel, id) {
    const find = (name) => panel.querySelector("#" + id + "-" + name);
    const base = find("base");
    const mirrors = find("mirrors");
    const status = find("status");
    const saved = getSource();
    base.value = saved.base;
    mirrors.value = saved.mirrors.join("\n");
    find("save").onclick = () => {
      try {
        preference = { base: base.value.trim() ? sourcePattern(base.value).pattern : "",
          mirrors: [...new Set(mirrors.value.split(/\r?\n/).filter((line) => line.trim()).map((line) => sourcePattern(line).pattern))] };
      } catch {
        status.textContent = "请填写 HTTPS 目录或含 {url} 的模板，地址中不能带账号密码。";
        return;
      }
      storeLocal(SOURCE_KEY, preference);
      preferred = {};
      storeLocal(PRIORITY_KEY, null);
      status.textContent = "已保存加速源。";
    };
    const usage = find("usage");
    const clear = find("clear");
    async function updateUsage() {
      try {
        const storage = await audioStorage();
        const keys = await storage.keys();
        const entries = await Promise.all(keys.map((key) => storage.match(key, false)));
        const bytes = entries.reduce((sum, response) => sum + (Number(response?.headers.get("Content-Length")) || 0), 0);
        usage.textContent = `已缓存 ${keys.length} 套听力 · ${(bytes / 1024 ** 2).toFixed(2)} MiB（最多 24 套 / 256 MiB，优先清理最久未用；可在精听中缓存）`;
        clear.disabled = keys.length === 0;
      } catch {
        usage.textContent = "当前浏览器无法读取听力缓存。";
      }
    }
    clear.onclick = async () => {
      clear.disabled = true;
      try {
        const storage = await audioStorage();
        await Promise.all((await storage.keys()).map((key) => storage.delete(key)));
        await updateUsage();
      } catch {
        usage.textContent = "暂时无法清理听力缓存，可重试。";
        clear.disabled = false;
      }
    };
    updateUsage();
  }

  function listeningKey(event) {
    if (event.defaultPrevented || event.isComposing || event.repeat || event.ctrlKey || event.metaKey ||
        event.altKey || event.shiftKey || event.target?.isContentEditable ||
        event.target?.closest?.('textarea, input, select, [role="textbox"], [contenteditable], dialog, audio, video')) return;
    if (event.key === " " && event.target?.closest?.("button, summary, a")) return;
    return ({ " ": "toggle", "[": "a", "]": "b", r: "replay", ",": "back", ".": "forward" })[event.key.toLowerCase()];
  }

  function inputMeter(stream, meter) {
    let context, clock;
    function close() {
      meter.hidden = true;
      clearInterval(clock);
      context?.close().catch(() => {});
      context = null;
    }
    try {
      context = new (root.AudioContext || root.webkitAudioContext)();
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      const wave = new Float32Array(analyser.fftSize);
      context.createMediaStreamSource(stream).connect(analyser); // Never connect the microphone to speakers.
      if (context.state === "suspended") context.resume().catch(close);
      clock = setInterval(() => {
        if (!context || context.state !== "running") { meter.hidden = true; return; }
        try {
          analyser.getFloatTimeDomainData(wave);
          let energy = 0;
          for (const sample of wave) energy += sample * sample;
          meter.value = Math.min(1, Math.sqrt(energy / wave.length) * 3);
          meter.hidden = false;
        } catch { close(); }
      }, 80);
    } catch { close(); }
    return close;
  }

  function createListeningPanel(paper, escapeHtml, collectWord, onPosition) {
    const panel = document.createElement("section");
    panel.className = "card listening-panel";
    panel.innerHTML = `
      <h2 class="card-title">听力精听</h2>
      <audio controls controlslist="nodownload noplaybackrate" preload="metadata" aria-label="听力音频" hidden></audio>
      <div class="row listening-recovery">
        <span role="status" data-media-status></span>
        <button type="button" data-audio-retry class="btn-quiet" hidden>重新加载</button>
        <button type="button" data-audio-open class="btn-quiet" hidden>从本地选择音频</button>
      </div>
      <input type="file" accept="audio/*,.m4a" hidden>
      <div class="row listening-controls">
        <label>倍速 <select class="select-control" aria-label="听力播放速度" data-rate>
          <option value="0.75">0.75×</option><option value="1" selected>1.0×</option><option value="1.25">1.25×</option>
        </select></label>
        <button type="button" class="btn-quiet" data-seek="-3">快退 3 秒</button>
        <button type="button" class="btn-quiet" data-seek="3">快进 3 秒</button>
        <button type="button" class="btn-secondary" data-marker="a">设 A 点</button>
        <button type="button" class="btn-secondary" data-marker="b">设 B 点</button>
        <button type="button" class="btn-quiet" data-clear>清除复读</button>
        <span class="mono" data-range></span>
      </div>
      <small class="muted">空格 播放/暂停　[ ] 标记 A/B　R 重听本段　, . 前后 3 秒（输入时停用）</small>
      <div class="row listening-actions">
        <button type="button" data-audio-cache class="btn-secondary" hidden>离线缓存本套</button>
      </div>
      <span class="muted" data-cache-note role="status" hidden></span>
      <div role="status" data-audio-status></div>`;
    const audio = panel.querySelector("audio");
    const file = panel.querySelector('input[type="file"]');
    const rate = panel.querySelector("[data-rate]");
    const jumps = Array.from(panel.querySelectorAll("[data-seek]"));
    const setA = panel.querySelector('[data-marker="a"]');
    const setB = panel.querySelector('[data-marker="b"]');
    const clear = panel.querySelector("[data-clear]");
    const range = panel.querySelector("[data-range]");
    const status = panel.querySelector("[data-audio-status]");
    const mediaStatus = panel.querySelector("[data-media-status]");
    const retry = panel.querySelector("[data-audio-retry]");
    const openFile = panel.querySelector("[data-audio-open]");
    const save = panel.querySelector("[data-audio-cache]");
    const cacheNote = panel.querySelector("[data-cache-note]");
    const shadow = document.createElement("details");
    shadow.innerHTML = `<summary>跟读对比 · 用 A–B 圈定当前句</summary>
      <div class="row"><button type="button" class="btn-secondary" data-record>开始跟读</button>
        <button type="button" class="btn-quiet" data-original>播放原声</button>
        <button type="button" class="btn-quiet" data-mine>回放我的跟读</button>
        <button type="button" class="btn-quiet" data-alternate>原声 → 跟读</button></div>
      <meter min="0" max="1" value="0" aria-label="麦克风输入" hidden></meter>
      <p class="muted" role="status"></p>`;
    panel.append(shadow);
    const record = shadow.querySelector("[data-record]");
    const original = shadow.querySelector("[data-original]");
    const mine = shadow.querySelector("[data-mine]");
    const alternate = shadow.querySelector("[data-alternate]");
    const hint = shadow.querySelector("[role=status]");
    const supported = typeof root.MediaRecorder === "function" && !!navigator.mediaDevices?.getUserMedia;
    const replay = document.createElement("audio");
    let recorder, stream, clip, excerpt, timeout, generation = 0, pending = false;
    function updateShadow() {
      record.textContent = recorder ? "停止录音" : "开始跟读";
      record.disabled = pending || !supported || (!active() && !recorder);
      original.disabled = pending || !!recorder || !active();
      mine.disabled = alternate.disabled = !clip || pending || !!recorder;
    }
    let closeMeter;
    function stopMic() {
      closeMeter?.();
      closeMeter = null;
      clearTimeout(timeout);
      stream?.getTracks().forEach(track => track.stop());
      stream = recorder = null;
    }
    function cleanShadow() {
      generation++;
      pending = false;
      if (excerpt) audio.pause();
      excerpt = null;
      if (recorder?.state === "recording") recorder.stop();
      stopMic();
      replay.pause();
      replay.removeAttribute("src");
      if (clip) URL.revokeObjectURL(clip);
      clip = null;
      hint.textContent = supported ? "录音只在本页临时保存，最长 3 分钟。" : "当前浏览器或页面不支持录音，请使用 HTTPS 或本机安全环境。";
      updateShadow();
    }
    shadow.ontoggle = () => { if (!shadow.open) cleanShadow(); };
    record.onclick = async () => {
      if (recorder) {
        if (recorder.state === "recording") recorder.stop();
        record.disabled = true;
        return;
      }
      cleanShadow();
      stopSpeech();
      audio.pause();
      const token = generation;
      pending = true;
      updateShadow();
      try {
        const input = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (generation !== token) { input.getTracks().forEach(track => track.stop()); return; }
        stream = input;
        const chunks = [];
        const mic = recorder = new root.MediaRecorder(input);
        mic.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
        mic.onerror = () => {
          if (token !== generation) return;
          cleanShadow();
          hint.textContent = "录音中断，请检查麦克风。";
        };
        mic.onstop = () => {
          if (token !== generation) return;
          stopMic();
          if (chunks.length) {
            clip = URL.createObjectURL(new Blob(chunks, { type: mic.mimeType || chunks[0].type }));
            replay.src = clip;
          }
          hint.textContent = clip ? "跟读已录好，收起面板后删除。" : "录音太短，请重试。";
          updateShadow();
        };
        mic.start();
        closeMeter = inputMeter(input, shadow.querySelector("meter"));
        pending = false;
        timeout = setTimeout(() => { if (mic.state === "recording") mic.stop(); }, 180000);
        hint.textContent = "正在跟读…";
        updateShadow();
      } catch {
        if (generation !== token) return;
        cleanShadow();
        hint.textContent = "未获麦克风权限或设备不可用，仍可正常精听。";
      }
    };
    function playMine() {
      excerpt = null;
      audio.pause();
      replay.currentTime = 0;
      replay.play().catch(() => { hint.textContent = "浏览器无法自动回放，请点击回放我的跟读。"; });
    }
    function playOriginal(follow) {
      replay.pause();
      audio.currentTime = a;
      excerpt = { follow };
      audio.play().catch(() => { excerpt = null; hint.textContent = "原声播放失败，请重试。"; });
    }
    function finishExcerpt() {
      const follow = excerpt.follow;
      excerpt = null;
      audio.pause();
      audio.currentTime = a;
      if (follow) playMine();
    }
    mine.onclick = playMine;
    original.onclick = () => playOriginal(false);
    alternate.onclick = () => playOriginal(true);
    const ready = () => audio.readyState >= 1 && Number.isFinite(audio.duration) && audio.duration > 0;
    let a = null;
    let b = null;
    let url = "";
    let frame = 0;
    let sourceRevision = 0;
    let sourceKind = "";
    let track, current, failover;
    let stored = false;
    let lastTime = 0;
    let resume = false;
    let lastRecorded = -1, restoringTime = null, playingHere = false;
    const active = () => ready() && a !== null && b !== null && b <= audio.duration;
    const position = (point) => Math.max(0, Math.min(point, audio.duration));
    const stamp = (time) => {
      if (time === null) return "—";
      const tenths = Math.floor(time * 10);
      return String(Math.floor(tenths / 600)).padStart(2, "0") + ":" + ((tenths % 600) / 10).toFixed(1).padStart(4, "0");
    };
    function refresh() {
      for (const control of [...jumps, setA]) control.disabled = !ready();
      setB.disabled = !ready() || a === null;
      clear.disabled = a === null;
      updateShadow();
      range.textContent = `A ${stamp(a)} · B ${stamp(b)}`;
    }
    function repeat() {
      if (active() && !audio.seeking && audio.currentTime >= b) {
        if (excerpt) finishExcerpt();
        else audio.currentTime = a;
      }
    }
    function tick() {
      repeat();
      frame = active() && !audio.paused ? requestAnimationFrame(tick) : 0;
    }
    function syncLoop() {
      cancelAnimationFrame(frame);
      frame = active() && !audio.paused ? requestAnimationFrame(tick) : 0;
    }
    function clearMarkers() {
      cleanShadow();
      a = b = null;
      status.textContent = "";
      refresh();
      syncLoop();
    }
    const stopSpeech = attachDictation(panel, paper, { audio, rate, ready, active, status, collectWord });
    const lifecycle = new AbortController();
    const options = { signal: lifecycle.signal };

    function rememberTime(force = false) {
      if (!onPosition || !ready() || audio.error || !sourceKind || restoringTime !== null) return;
      const time = audio.ended ? 0 : audio.currentTime;
      if (!force && Math.abs(lastRecorded - time) < 2) return;
      lastRecorded = time;
      onPosition(time);
    }
    function resumeAt(seconds) {
      audio.pause();
      resume = playingHere = false;
      restoringTime = lastTime = seconds;
      if (ready()) {
        lastTime = seconds < audio.duration ? seconds : 0;
        if (audio.currentTime !== lastTime) audio.currentTime = lastTime;
        else restoringTime = null;
      }
    }
    root.addEventListener("pagehide", () => { if (playingHere) rememberTime(true); }, options);
    audio.addEventListener("seeked", () => {
      if (restoringTime !== null) { restoringTime = null; return; }
      rememberTime(true);
    }, options);

    root.addEventListener("pagehide", cleanShadow, options);
    function resetSource(src, kind) {
      cleanShadow();
      stopSpeech();
      sourceKind = kind;
      audio.hidden = true;
      save.hidden = true;
      if (src) audio.src = src;
      else audio.removeAttribute("src");
      audio.load();
      audio.playbackRate = Number(rate.value);
      refresh();
      syncLoop();
    }

    function unavailable(message) {
      failover?.stop();
      current = null;
      resetSource("", "");
      mediaStatus.textContent = message === "当前离线" ? "当前离线，本套音频未缓存。请点「从本地选择音频」，或联网后点「重新加载」。"
        : message === "当前网络较慢" ? "当前网络较慢，请点「重新加载」或选择本地音频。" : message;
      retry.hidden = !(paper.audio_url || paper.listening_file);
      openFile.hidden = false;
    }

    async function playOnline(force = false) {
      const revision = ++sourceRevision;
      const stale = () => revision !== sourceRevision || lifecycle.signal.aborted;
      failover?.stop();
      if (url) URL.revokeObjectURL(url);
      url = "";
      resetSource("", "");
      retry.hidden = true;
      openFile.hidden = true;
      cacheNote.hidden = true;
      stored = false;
      mediaStatus.textContent = "正在加载听力…";
      let candidates;
      let defaultBase = "";
      if (paper.audio_url) {
        candidates = [{ id: "imported", url: paper.audio_url, label: "试卷提供的音频" }];
      } else {
        const source = getSource();
        if (!paper.listening_file) {
          unavailable("本卷暂无听力录音。");
          return;
        }
        try {
          const data = await loadManifest();
          if (stale()) return;
          track = data.tracks?.[paper.listening_file.replaceAll("\\", "/")];
          defaultBase = typeof data.defaultBase === "string" ? data.defaultBase : "";
          const mode = root.VerbaAssetsConfig?.listening;
          candidates = buildCandidates(track, source, { defaultBase, sameOrigin: mode !== "release" });
          if (!candidates.length) {
            unavailable("本卷暂无听力录音。");
            return;
          }
          const saved = root.caches ? await audioStorage().then((storage) => storage.match(cacheKey(track)))
            .then((response) => response?.blob()).catch(() => null) : null;
          if (stale()) return;
          if (saved) {
            stored = true;
            url = URL.createObjectURL(saved);
            resetSource(url, "cached");
            return;
          }
          const localPreview = ["localhost", "127.0.0.1", "[::1]", ""].includes(root.location.hostname);
          if (!force && localPreview && !mode && !source.base && !defaultBase && root.navigator?.onLine !== false) {
            unavailable("本卷暂无听力录音。");
            return;
          }
        } catch {
          if (!stale()) unavailable(root.navigator?.onLine === false ? "当前离线" : "当前网络较慢");
          return;
        }
      }
      if (root.navigator?.onLine === false) { unavailable("当前离线"); return; }
      const remembered = preferred || readLocal(PRIORITY_KEY);
      const recent = !force && (remembered?.defaultBase || "") === defaultBase ? remembered : null;
      failover = createFailover(preferCandidate(candidates, recent), {
        hasMetadata: ready,
        onPlaying: (candidate) => rememberCandidate(candidate, defaultBase),
        start(candidate) {
          current = candidate;
          mediaStatus.textContent = "正在加载听力…";
          resetSource(candidate.url, "online");
        },
        exhausted() { unavailable("当前网络较慢"); },
      });
      failover.start();
    }

    retry.onclick = () => playOnline(true);
    openFile.onclick = () => file.click();
    file.onchange = () => {
      const selected = file.files[0];
      if (!selected) return;
      file.value = "";
      sourceRevision++;
      failover?.stop();
      lastTime = restoringTime ?? 0;
      resume = false;
      if (url) URL.revokeObjectURL(url);
      url = URL.createObjectURL(selected);
      mediaStatus.textContent = "正在读取本地音频…";
      cacheNote.hidden = true;
      retry.hidden = true;
      openFile.hidden = true;
      clearMarkers();
      resetSource(url, "local");
    };
    save.onclick = async () => {
      if (sourceKind !== "online" || !track || !current) return;
      const node = current;
      save.disabled = true;
      cacheNote.hidden = false;
      cacheNote.textContent = "正在保存听力…";
      const revision = sourceRevision;
      try {
        await saveAudio(track, node.url, AbortSignal.any([lifecycle.signal, AbortSignal.timeout(90000)]));
        if (sourceRevision !== revision) return;
        stored = true;
        cacheNote.hidden = true;
        save.textContent = "已离线缓存";
      } catch (error) {
        if (sourceRevision !== revision) return;
        if (error.name === "TypeError") {
          cacheNote.textContent = "当前来源暂不支持离线保存，可继续在线播放。";
          if (current === node) save.hidden = true;
        } else if (error.name === "QuotaExceededError") {
          cacheNote.textContent = "本机存储空间不足，可在设置中清理听力缓存。";
        } else {
          cacheNote.textContent = "离线缓存未完成，可继续在线播放。";
        }
      } finally {
        if (sourceRevision === revision) save.disabled = stored;
      }
    };
    rate.onchange = () => {
      audio.defaultPlaybackRate = audio.playbackRate = Number(rate.value);
    };
    for (const jump of jumps) {
      jump.onclick = () => { if (ready()) audio.currentTime = position(audio.currentTime + Number(jump.dataset.seek)); };
    }
    setA.onclick = () => {
      cleanShadow();
      a = audio.currentTime;
      if (b !== null && b - a < 0.3) b = null;
      status.textContent = "";
      refresh();
      syncLoop();
    };
    setB.onclick = () => {
      if (audio.currentTime - a < 0.3) {
        status.textContent = "B 点须至少晚于 A 点 0.3 秒。";
        return;
      }
      cleanShadow();
      b = audio.currentTime;
      audio.currentTime = a;
      status.textContent = "";
      refresh();
      syncLoop();
    };
    clear.onclick = clearMarkers;
    document.addEventListener("keydown", event => {
      const action = listeningKey(event);
      if (!action || !panel.isConnected || !panel.getClientRects().length || !ready() ||
          document.querySelector("dialog[open]") || pending || recorder) return;
      event.preventDefault();
      if (action === "toggle") {
        if (audio.paused) audio.play().catch(() => { status.textContent = "请点击音频控件重试。"; });
        else audio.pause();
      } else if (action === "a") setA.click();
      else if (action === "b") setB.click();
      else if (action === "replay") {
        if (active()) playOriginal(false);
        else status.textContent = "先用 [ 和 ] 选取 A–B 区间。";
      } else audio.currentTime = position(audio.currentTime + (action === "back" ? -3 : 3));
    }, options);
    audio.addEventListener("loadedmetadata", () => {
      if (!ready()) return;
      failover?.ready();
      audio.hidden = false;
      mediaStatus.textContent = "";
      save.textContent = stored ? "已离线缓存" : "离线缓存本套";
      save.disabled = stored;
      save.hidden = !stored && (sourceKind !== "online" || !root.caches || !Number.isSafeInteger(track?.bytes) || track.bytes <= 0);
      if (restoringTime !== null) resumeAt(restoringTime);
      else if (lastTime) audio.currentTime = position(lastTime);
      if (resume) audio.play().catch(() => {});
      refresh();
    }, options);
    audio.addEventListener("durationchange", refresh, options);
    audio.addEventListener("timeupdate", () => {
      if (ready() && restoringTime === null) lastTime = audio.currentTime;
      if (playingHere && !audio.paused) rememberTime();
      if (!audio.paused) repeat();
    }, options);
    audio.addEventListener("play", () => {
      stopSpeech();
      playingHere = true;
      rememberTime(true);
      resume = true;
      if (active() && (audio.currentTime < a || audio.currentTime >= b)) audio.currentTime = a;
      syncLoop();
    }, options);
    audio.addEventListener("pause", () => {
      if (playingHere) rememberTime(true);
      playingHere = false;
      if (ready() && !audio.error) { resume = false; failover?.ready(); }
      syncLoop();
    }, options);
    audio.addEventListener("ended", () => {
      if (excerpt) { finishExcerpt(); return; }
      if (active()) {
        audio.currentTime = a;
        audio.play().catch(() => {});
      }
    }, options);
    audio.addEventListener("waiting", () => {
      if (sourceKind === "online" && resume) failover?.wait(() => !resume || audio.readyState >= 3);
    }, options);
    audio.addEventListener("playing", () => { if (sourceKind === "online") failover?.playing(); }, options);
    audio.addEventListener("error", () => {
      if (!audio.error) return;
      if (sourceKind === "online") failover?.fail("加载失败");
      else if (sourceKind === "cached") {
        unavailable("无法播放已缓存的录音。");
        audioStorage().then((storage) => storage.delete(cacheKey(track))).catch(() => {});
      } else if (sourceKind === "local") unavailable("无法播放此音频，请选择其他文件。");
    }, options);
    root.addEventListener("online", () => { if (!sourceKind) playOnline(); }, options);
    root.addEventListener("offline", () => {
      if (sourceKind === "online" || !sourceKind) playOnline();
    }, options);
    cleanShadow();
    refresh();
    playOnline();
    return {
      panel,
      key: paper.paper_key,
      resumeAt,
      pause: () => { cleanShadow(); resume = false; audio.pause(); stopSpeech(); },
      dispose: () => {
        if (playingHere) rememberTime(true);
        cleanShadow();
        lifecycle.abort();
        failover?.stop();
        stopSpeech();
        audio.pause();
        cancelAnimationFrame(frame);
        audio.removeAttribute("src");
        audio.load();
        if (url) URL.revokeObjectURL(url);
        url = "";
      },
    };
  }

  async function examRecording(paper) {
    if (!paper.listening_file || !root.caches) return null;
    const manifest = await loadManifest();
    const track = manifest.tracks?.[paper.listening_file.replaceAll("\\", "/")];
    if (!track) return null;
    const saved = await (await audioStorage()).match(cacheKey(track));
    return saved?.blob();
  }
  root.VerbaListening = { examRecording, listeningKey, inputMeter, createListeningPanel, diffTranscript, transcriptSentences, sourcePattern,
    buildCandidates, preferCandidate, createFailover, sourceMarkup, bindSource };
})(typeof window === "undefined" ? globalThis : window);
