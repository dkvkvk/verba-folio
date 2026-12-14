// Optional UID-keyed records: milliseconds, unlike the older seconds-based attempt history.
(function (root) {
  "use strict";

  const presets = [
    ["location", "定位偏差", "先圈题干关键词，再回原文核对上下句。"],
    ["syntax", "长难句误解", "先找主谓宾，再补回修饰成分和从句。"],
    ["polysemy", "熟词僻义", "把词放回原句，比较搭配与上下文。"],
    ["distractor", "干扰项/偷换概念", "逐项核对主语、范围和因果方向。"],
    ["careless", "审题粗心", "圈出否定词和限定词，再检查选项。"],
    ["listening", "听力连读/走神", "回放漏听句，标出连读后跟读一遍。"],
  ];
  const object = value => !!value && typeof value === "object" && !Array.isArray(value);
  const clean = note => Array.from(note.trim()).slice(0, 120).join("");
  const rank = row => row.tags.join(",") + "\n" + row.note;
  function wins(row, old) {
    if (!old || row.updated_at !== old.updated_at) return !old || row.updated_at > old.updated_at;
    if (row.deleted !== old.deleted) return row.deleted;
    return rank(row) > rank(old); // UTF-16 code-unit order, not localeCompare.
  }

  function normalize(uid, row) {
    if (!uid.trim() || uid.length > 300 || /[\0\uD800-\uDFFF]/u.test(uid) || !object(row) || row.uid !== uid ||
        (Object.hasOwn(row, "tags") && !Array.isArray(row.tags)) ||
        (Object.hasOwn(row, "note") && typeof row.note !== "string") || /[\0\uD800-\uDFFF]/u.test(row.note || "") ||
        !Number.isSafeInteger(row.updated_at) || row.updated_at < 0 ||
        (Object.hasOwn(row, "deleted") && typeof row.deleted !== "boolean")) return null;
    const updated_at = row.updated_at;
    if (row.deleted) return { uid, tags: [], note: "", updated_at, deleted: true };
    if (!Array.isArray(row.tags)) return null;
    const tags = presets.map(([key]) => key).filter(key => row.tags.includes(key)).slice(0, 3);
    return tags.length ? { uid, tags, note: clean(row.note || ""), updated_at, deleted: false } : null;
  }

  function merge(groups, strict = false) {
    const selected = new Map();
    const invalid = () => { if (strict) throw new Error("web_records.mistakeTags 含无效记录。"); };
    for (const group of groups) {
      if (group === undefined) continue;
      if (!object(group)) { invalid(); continue; }
      for (const [uid, raw] of Object.entries(group)) {
        const row = normalize(uid, raw);
        if (!row) { invalid(); continue; }
        if (wins(row, selected.get(uid))) selected.set(uid, row);
      }
    }
    return selected.size ? { mistakeTags: Object.fromEntries([...selected.keys()].sort().map(uid => [uid, selected.get(uid)])) } : {};
  }

  function distribution(records, include = () => true) {
    const questions = Object.values(records.mistakeTags || {}).filter(row => !row.deleted && include(row));
    return presets.map(([id, label, tip]) => {
      const count = questions.filter(row => row.tags.includes(id)).length;
      return { id, label, tip, count, percent: Math.round(100 * count / (questions.length || 1)) };
    }).sort((a,b) => b.count - a.count);
  }

  function top(records, include) {
    return distribution(records, include).filter(item => item.count).slice(0, 3);
  }

  function mount(parent, uid, { state, saveState, scheduleSave, mergeSavedProgress, showToast, reviewAllowed }) {
    if (!reviewAllowed()) return;
    const group = document.createElement("fieldset");
    group.className = "mistake-tags";
    group.innerHTML = `<legend>错因标签 · 最多 3 项</legend>
      <div class="row">${presets.map(([id, label]) => `<label><input type="checkbox" value="${id}"> ${label}</label>`).join("")}</div>
      <input type="text" class="input-control" placeholder="勾选错因后可添加备注（最多 120 字）" aria-label="错因备注">`;
    const boxes = [...group.querySelectorAll("[type=checkbox]")];
    const note = group.querySelector("[type=text]");
    const previous = state.webRecords.mistakeTags?.[uid];
    for (const box of boxes) box.checked = previous?.tags?.includes(box.value) || false;
    note.value = previous?.note || "";
    const selected = () => boxes.filter(box => box.checked).map(box => box.value);
    const reflect = tags => {
      for (const box of boxes) box.disabled = !box.checked && tags.length >= 3;
      note.disabled = !tags.length;
      if (note.disabled) note.value = "";
    };
    const write = immediate => {
      if (!reviewAllowed()) return;
      if (immediate) mergeSavedProgress();
      const tags = selected();
      reflect(tags);
      const records = state.webRecords.mistakeTags ||= {};
      const updated_at = Math.max(Date.now(), (records[uid]?.updated_at || 0) + 1);
      const row = normalize(uid, { uid, tags, note: note.value, updated_at, deleted: !tags.length });
      if (!row) return;
      Object.defineProperty(records, uid, { value: row, enumerable: true, configurable: true, writable: true });
      try { immediate ? saveState() : scheduleSave(); }
      catch (error) { showToast("错因暂存在当前页面：" + error.message); }
    };
    reflect(selected());
    for (const box of boxes) box.onchange = () => write(true);
    note.oninput = () => {
      if (Array.from(note.value).length > 120) note.value = Array.from(note.value).slice(0, 120).join("");
      write(false);
    };
    note.onchange = () => write(true);
    parent.append(group);
  }

  root.VerbaMistakeTags = { presets, merge, distribution, top, mount };
})(typeof window === "undefined" ? globalThis : window);
