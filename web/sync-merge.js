// Snapshot normalization, conflict resolution and sync preview.
(function () {
  const { LAN_FORMAT, ENCRYPTED_FORMAT } = window.VerbaSyncEnvelope;
  const skills = window.VerbaVocabStudy;
  const core = window.VerbaVocabCore;

  function normalizeSnapshot(raw, strict = false) {
    const snap = core.isObject(raw) ? raw : {};
    const study = core.isObject(snap.study) ? snap.study : null;
    const vocabulary = Array.isArray(snap.vocabulary) ? snap.vocabulary : [];
    if (strict && Object.prototype.hasOwnProperty.call(snap, "vocab_study")) skills.checkSyncStudy(snap.vocab_study);
    const progress = Object.prototype.hasOwnProperty.call(snap, "vocab_study")
      ? skills.normalize(snap.vocab_study, strict) : skills.normalize({});
    return {
      format: LAN_FORMAT,
      study,
      vocabulary: vocabulary.filter((w) => core.isObject(w) && typeof w.term === "string" && w.term.trim())
        .map((row) => normalizeCard(row, strict)),
      ...(Object.values(progress).some((part) => Object.keys(part).length) ? { vocab_study: progress } : {}),
    };
  }

  function normalizeCard(row, strict = false) {
    const { usphone, ukphone, book_id, wrong_count, letter_mistakes, ...card } = row;
    const optional = core.normalizeWord(row) || {};
    for (const key of ["usphone", "ukphone", "book_id"]) {
      if (optional[key]) card[key] = optional[key];
    }
    card.tags = Object.hasOwn(row, "tags") ? core.normalizeTags(row.tags, strict) : [];
    return { ...card, reviewed_at: Number(card.reviewed_at) || 0, ...skills.cardMistakes({ ...(wrong_count === undefined ? {} : { wrong_count }),
      ...(letter_mistakes === undefined ? {} : { letter_mistakes }) }) };
  }

  function cardRank(row) {
    const time = (value) => Math.min(4102444800, Math.max(0, Number(value) || 0));
    return [time(row.updated_at), time(row.due), Math.min(4, Math.max(0, Number(row.stage) || 0)),
      Boolean(row.meaning), String(row.meaning || "")];
  }

  function wordContexts(...groups) {
    const contexts = new Map();
    for (const group of groups) {
      if (!Array.isArray(group)) continue;
      for (const item of group.slice(0, 24)) {
        if (!core.isObject(item)) continue;
        const row = {};
        for (const [field, limit] of [["paper_key", 250], ["uid", 300], ["title", 200], ["sentence", 800], ["section", 32]]) {
          row[field] = core.textField(item[field], limit);
        }
        if (!row.paper_key || !row.uid || !row.sentence) continue;
        if (Number.isFinite(item.audio_pos) && item.audio_pos >= 0 && item.audio_pos <= 36000) {
          row.audio_pos = Math.round(item.audio_pos * 100) / 100;
        }
        const key = JSON.stringify([row.uid, row.sentence, row.audio_pos]);
        if (!contexts.has(key)) contexts.set(key, row);
      }
    }
    return Array.from(contexts.values()).slice(0, 12);
  }

  function mergeVocabulary(left, right, progress) {
    const cards = new Map();
    for (const card of [...left, ...right]) {
      const key = core.wordKey(card.term);
      const previous = cards.get(key);
      if (!previous) {
        cards.set(key, card);
        continue;
      }
      const a = cardRank(card);
      const b = cardRank(previous);
      const difference = a.findIndex((value, index) => value !== b[index]);
      const next = difference !== -1 && a[difference] > b[difference] ? card : previous;
      const other = next === card ? previous : card;
      const result = { ...other, ...next, ...skills.mergeCardMistakes(previous, card) };
      if (previous.tags || card.tags) result.tags = core.mergeTags(previous, card);
      const contexts = wordContexts(next.contexts, other.contexts);
      if (contexts.length) result.contexts = contexts;
      result.reviewed_at = Math.max(Number(previous.reviewed_at) || 0, Number(card.reviewed_at) || 0);
      cards.set(key, result);
    }
    return Array.from(cards.values(), (card) => skills.projectWord(progress, card));
  }

  function normalizeWebRecords(raw, strict = false) {
    const rec = core.isObject(raw) ? raw : {};
    if (strict && raw !== undefined && !core.isObject(raw)) throw new Error("web_records 应为对象。");
    const list = (field, valid) => {
      if (strict && field in rec && (!Array.isArray(rec[field]) ||
          rec[field].some((row) => !core.isObject(row) || !valid(row)))) throw new Error("web_records." + field + " 含无效记录。");
      return Array.isArray(rec[field]) ? rec[field].filter((row) => core.isObject(row) && valid(row)) : [];
    };
    const id = (value) => typeof value === "string" && value.length > 0 && value.length <= 300;
    const compositionId = (value) => typeof value === "string" && value.length > 0 && Array.from(value).length <= 300;
    const stamp = (value) => Number.isFinite(value) && value >= 0 && value <= 4102444800;
    return {
      ...window.VerbaMistakeTags.merge([rec.mistakeTags], strict),
      examSims: list("examSims", row => id(row.id) && id(row.paper_key) &&
        ["cet4", "cet6", "kaoyan"].includes(row.exam) && stamp(row.submitted_at) && stamp(row.updated_at) &&
        [row.objective, "total" in row ? row.total : 0].every(n => Number.isFinite(n) && n >= 0 && n <= (row.exam === "kaoyan" ? 100 : 710)) &&
        (!("resumed" in row) || typeof row.resumed === "boolean") &&
        (!("used" in row) || Array.isArray(row.used) && row.used.length <= 3 &&
          row.used.every(n => Number.isInteger(n) && n >= 0 && n <= 10800)) &&
        ["answers", "drafts"].every(k => !(k in row) || core.isObject(row[k]) &&
          Object.entries(row[k]).every(([uid,text]) => id(uid) && typeof text === "string")) &&
        ["writing", "translation"].every(k => !(k in row) || (Array.isArray(row[k]) && row[k].length === 5 &&
          row[k].every(n => Number.isInteger(n) && n >= 0 && n <= 3)))),
      videoLinks: window.VerbaVideo.merge(rec.videoLinks === undefined ? [] : rec.videoLinks, strict),
      bookmarks: list("bookmarks", (row) => (id(row.uid) || id(row.paper_key)) && stamp(row.updated_at ?? 0)),
      notes: list("notes", (row) => (id(row.uid) || id(row.paper_key)) && typeof row.note === "string" && stamp(row.updated_at ?? 0)),
      attempts: list("attempts", (row) => id(row.uid) && typeof row.chosen === "string" &&
        stamp(row.submitted_at ?? 0) && [0, 1, false, true].includes(row.is_correct) &&
          (!("round_finished" in row) || typeof row.round_finished === "boolean")),
      highlights: list("highlights", (row) => compositionId(row.id) && compositionId(row.paper_key) &&
        ["passage", "transcript"].includes(row.target) && Number.isInteger(row.start) && Number.isInteger(row.end) &&
        row.start >= 0 && row.end > row.start && row.end <= 3000000 &&
        typeof row.text === "string" && row.text.length === row.end - row.start && row.text.length <= 8000 &&
        ![row.id, row.paper_key, row.text].some((value) => /[\uD800-\uDFFF]/u.test(value)) &&
        ["yellow", "green", "blue"].includes(row.color) &&
        typeof row.note === "string" && Array.from(row.note).length <= 4000 && !/[\uD800-\uDFFF]/u.test(row.note) &&
        typeof row.deleted === "boolean" && stamp(row.updated_at))
        .map(({ id, paper_key, target, start, end, text, color, note, deleted, updated_at }) =>
          ({ id, paper_key, target, start, end, text, color, note, deleted, updated_at })),
      compositions: list("compositions", (row) => compositionId(row.uid) && compositionId(row.paper_key) &&
        ["writing", "translation"].includes(row.type) && typeof row.draft === "string" &&
        typeof row.ai_feedback === "string" && stamp(row.updated_at) &&
        (!("completed_at" in row) || stamp(row.completed_at)) && Array.isArray(row.rubric_checks) &&
        row.rubric_checks.every((i) => Number.isInteger(i) && i >= 0 && i < 20))
        .map(({ uid, paper_key, type, draft, rubric_checks, ai_feedback, updated_at, completed_at, ...studio }) => ({
          ...studio,
          uid, paper_key, type, draft, rubric_checks: [...new Set(rubric_checks)].sort((a, b) => a - b), ai_feedback, updated_at,
          ...(completed_at === undefined ? {} : { completed_at }),
        })),
      mastery: list("mastery", (row) => id(row.uid) && typeof row.resolved === "boolean" && stamp(row.updated_at))
        .map(({ uid, resolved, updated_at }) => ({ uid, resolved, updated_at })),
    };
  }

  // A submitted simulation is an indivisible snapshot. Never combine answers from different revisions.
  function mergeSims(rows) {
    const byId = new Map();
    const numeric = ["updated_at", "total", "objective", "submitted_at"];
    // Equal numeric fields can be serialized as 1, 1.0 or 1e0 by different clients.
    const tie = row => JSON.stringify(stableRecord(Object.fromEntries(
      Object.entries(row).filter(([key]) => !numeric.includes(key)))));
    function wins(a, b) {
      for (const field of numeric) {
        if ((a[field] ?? -1) !== (b[field] ?? -1)) return (a[field] ?? -1) > (b[field] ?? -1);
      }
      return tie(a) > tie(b);
    }
    for (const row of rows) {
      const old = byId.get(row.id);
      if (!old || wins(row, old)) byId.set(row.id, row);
    }
    return [...byId.values()].sort((a,b) => a.id < b.id ? -1 : Number(a.id > b.id));
  }

  function mergeMastery(left, right) {
    const rows = new Map();
    for (const row of [...left, ...right]) {
      const previous = rows.get(row.uid);
      if (!previous || row.updated_at > previous.updated_at ||
          (row.updated_at === previous.updated_at && row.resolved && !previous.resolved)) rows.set(row.uid, row);
    }
    return Array.from(rows.values()).sort((a, b) => a.uid < b.uid ? -1 : Number(a.uid > b.uid));
  }

  function mergeCompositions(left, right) {
    const key = (row) => JSON.stringify([row.paper_key, row.uid]);
    const compare = (a, b) => a === b ? 0 : a > b ? 1 : -1;
    const rank = (row) => [row.updated_at, row.type, row.draft, row.ai_feedback, row.rubric_checks.join(","), row.completed_at ?? -1];
    const rows = new Map();
    for (const row of [...left, ...right]) {
      const prior = rows.get(key(row));
      const a = rank(row);
      const b = prior && rank(prior);
      const index = b ? a.findIndex((value, i) => value !== b[i]) : -1;
      const winner = !prior || (index >= 0 ? compare(a[index], b[index]) > 0 : winsTie(row, prior)) ? row : prior;
      const completed = Math.max(prior?.completed_at ?? -1, row.completed_at ?? -1);
      rows.set(key(row), completed < 0 ? winner : { ...winner, completed_at: completed });
    }
    return [...rows.values()].sort((a, b) => compare(a.paper_key, b.paper_key) || compare(a.uid, b.uid));
  }

  function mergeHighlights(left, right) {
    const rows = new Map();
    const compare = (a, b) => a === b ? 0 : a < b ? -1 : 1;
    const rank = (row) => [row.updated_at, row.deleted, row.target, row.start, row.end, row.text, row.color, row.note];
    for (const row of [...left, ...right]) {
      const key = JSON.stringify([row.paper_key, row.id]);
      const prior = rows.get(key);
      if (!prior) { rows.set(key, row); continue; }
      const previous = rank(prior);
      const next = rank(row);
      const i = next.findIndex((value, index) => value !== previous[index]);
      if (i !== -1 && compare(next[i], previous[i]) > 0) rows.set(key, row);
    }
    return [...rows.values()].sort((a, b) => compare(a.paper_key, b.paper_key) || compare(a.id, b.id));
  }

  const NATIVE_TABLES = ["sessions", "wrong_book", "favorites", "notes", "text_marks", "manual_fixes"];
  const nativeStamp = (value) => (Date.parse(value) || 0) / 1000;
  // The desktop database validates UUIDs. Older peers renumbered text marks
  // like session ids, so match the original span and keep its UUID when present.
  const markKey = row => JSON.stringify([row.paper_key, row.section, row.passage_index,
    row.start_offset, row.end_offset, row.text, row.created_at]);
  const markRank = row => (typeof row.id === "string" ? "1" : "0") + String(row.id);
  function mergeNativeStudy(left, right) {
    if (left?.format !== "cet6-backup" || right?.format !== "cet6-backup") return right || left || null;
    const sessions = new Map();
    const refs = [];
    const rank = (row) => [Boolean(row.submitted_at), nativeStamp(row.submitted_at || row.updated_at), row.state_revision || 0];
    const newer = (a, b) => {
      const first = rank(a), second = rank(b);
      const difference = first.findIndex((value, index) => value !== second[index]);
      return difference >= 0 && first[difference] > second[difference];
    };
    for (const study of [left, right]) {
      const ids = new Map();
      for (const row of study.sessions) {
        const key = row.session_key || JSON.stringify([row.paper_key, row.started_at, row.mode, row.scope_json, row.answers_json]);
        const prior = sessions.get(key);
        if (!prior || newer(row, prior)) sessions.set(key, row);
        ids.set(row.id, key);
      }
      refs.push(ids);
    }
    const ids = new Map();
    const merged = { ...left, ...right, sessions: Array.from(sessions, ([key, row], index) => {
      ids.set(key, index + 1);
      return { ...row, id: index + 1 };
    }) };
    for (const table of NATIVE_TABLES.slice(1)) {
      const records = new Map();
      [left, right].forEach((study, side) => {
        for (const original of study[table] || []) {
          const row = { ...original };
          const key = table === "manual_fixes" ? JSON.stringify([row.uid, row.field]) :
            table === "text_marks" ? markKey(row) : row.uid;
          const prior = records.get(key);
          if (table === "text_marks") {
            if (!prior || markRank(row) > markRank(prior)) records.set(key, row);
            continue;
          }
          if (table === "wrong_book") {
            row.session_id = ids.get(refs[side].get(row.session_id)) ?? null;
            row.first_wrong_at ??= null;
            row.last_wrong_at ??= null;
            if (prior) {
              const latest = nativeStamp(row.updated_at || row.last_wrong_at) > nativeStamp(prior.updated_at || prior.last_wrong_at) ? row : prior;
              const last = nativeStamp(row.last_wrong_at) > nativeStamp(prior.last_wrong_at) ? row : prior;
              records.set(key, { ...latest, session_id: last.session_id, last_wrong_at: last.last_wrong_at,
                first_wrong_at: [row.first_wrong_at, prior.first_wrong_at].filter(Boolean).sort()[0] ?? null,
                wrong_count: Math.max(row.wrong_count, prior.wrong_count) });
              continue;
            }
          }
          if (!prior || nativeStamp(row.updated_at || row.created_at) > nativeStamp(prior.updated_at || prior.created_at)) records.set(key, row);
        }
      });
      merged[table] = Array.from(records.values());
      if (table === "text_marks") merged[table].sort((a, b) => markKey(a) < markKey(b) ? -1 : Number(markKey(a) > markKey(b)));
    }
    return merged;
  }

  // Legacy records may share a timestamp. Prefer a deletion, then the more
  // complete record, and finally the same UTF-16 ordering on all clients.
  function winsTie(a, b) {
    const deleted = Number(!!a.deleted) - Number(!!b.deleted);
    const fields = Object.keys(a).length - Object.keys(b).length;
    if (deleted || fields) return (deleted || fields) > 0;
    return JSON.stringify(stableRecord(a)) > JSON.stringify(stableRecord(b));
  }

  const stamp = row => [row.updated_at, row.reviewed_at, row.submitted_at].find(n => n && Number.isFinite(n)) || 0;
  const bookmarkId = row => row.uid || row.paper_key + "::" + (row.q_no ?? "");
  function mergeByKey(a, b, keyFn) {
    const map = new Map();
    [...(a || []), ...(b || [])].forEach((item) => {
      if (!item || typeof item !== "object") return;
      const k = keyFn(item);
      const prev = map.get(k);
      if (prev === item) return;
      if (!prev) {
        map.set(k, item);
        return;
      }
      const delta = stamp(item) - stamp(prev);
      const newer = delta ? delta > 0 : winsTie(item, prev);
      map.set(k, newer ? { ...prev, ...item } : { ...item, ...prev });
    });
    const compare = (x, y) => x === y ? 0 : x > y ? 1 : -1;
    return Array.from(map.values()).sort((x, y) => stamp(x) - stamp(y) ||
      compare(x.uid || x.paper_key, y.uid || y.paper_key) ||
      compare(String(x.q_no ?? ""), String(y.q_no ?? "")) || compare(x.chosen || "", y.chosen || ""));
  }

  function mergeState(localSnap, localWebRecords, remotePayload, fromCloud = true) {
    if (remotePayload?.format === ENCRYPTED_FORMAT) throw new Error("请先解密云端档案。");
    const aSnap = normalizeSnapshot(localSnap);
    const aWeb = normalizeWebRecords(localWebRecords);
    if (!remotePayload || typeof remotePayload !== "object") {
      return { snapshot: aSnap, web_records: aWeb };
    }
    let rawRemoteSnap = "snapshot" in remotePayload ? remotePayload.snapshot : remotePayload;
    if (core.isObject(rawRemoteSnap) && !("vocab_study" in rawRemoteSnap) && "vocab_study" in remotePayload) {
      rawRemoteSnap = { ...rawRemoteSnap, vocab_study: remotePayload.vocab_study };
    }
    const bSnap = normalizeSnapshot(rawRemoteSnap, fromCloud);
    const remoteRecords = remotePayload.web_records;
    if (fromCloud && core.isObject(remoteRecords) && Object.hasOwn(remoteRecords, "highlights")) {
      normalizeWebRecords({ highlights: remoteRecords.highlights }, true);
    }
    if (fromCloud && core.isObject(remoteRecords) && Object.hasOwn(remoteRecords, "examSims")) {
      normalizeWebRecords({ examSims: remoteRecords.examSims }, true);
    }
    if (fromCloud && core.isObject(remoteRecords) && Object.hasOwn(remoteRecords, "mistakeTags")) {
      normalizeWebRecords({ mistakeTags: remoteRecords.mistakeTags }, true);
    }
    const bWeb = normalizeWebRecords(remoteRecords);
    const progress = skills.merge(aSnap.vocab_study, bSnap.vocab_study);
    const vocabulary = mergeVocabulary(aSnap.vocabulary, bSnap.vocabulary, progress);
    const study = mergeNativeStudy(aSnap.study, bSnap.study);

    const examSims = mergeSims([...aWeb.examSims, ...bWeb.examSims]);
    const web_records = {
      ...window.VerbaMistakeTags.merge([aWeb.mistakeTags, bWeb.mistakeTags]),
      ...(examSims.length ? { examSims } : {}),
      videoLinks: window.VerbaVideo.merge([...aWeb.videoLinks, ...bWeb.videoLinks]),
      bookmarks: mergeByKey(aWeb.bookmarks, bWeb.bookmarks, bookmarkId),
      notes: mergeByKey(aWeb.notes, bWeb.notes, (x) => x.uid || x.paper_key),
      attempts: mergeByKey(
        aWeb.attempts,
        bWeb.attempts,
        (x) => JSON.stringify([x.uid, x.submitted_at || 0, x.chosen])
      ),
      mastery: mergeMastery(aWeb.mastery, bWeb.mastery),
      compositions: mergeCompositions(aWeb.compositions, bWeb.compositions),
      highlights: mergeHighlights(aWeb.highlights, bWeb.highlights),
    };
    return {
      snapshot: { format: LAN_FORMAT, study, vocabulary,
        ...(Object.values(progress).some((part) => Object.keys(part).length) ? { vocab_study: progress } : {}) },
      web_records,
    };
  }

  const previewFields = {
    vocabulary: (row) => core.wordKey(row.term),
    highlights: (row) => JSON.stringify([row.paper_key, row.id]),
    compositions: (row) => JSON.stringify([row.paper_key, row.uid]),
    mastery: (row) => row.uid,
    videoLinks: (row) => row.key,
    mistakeTags: (row) => row.uid,
    examSims: (row) => row.id,
  };

  function stableRecord(value) {
    if (Array.isArray(value)) return value.map(stableRecord);
    if (!core.isObject(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableRecord(value[key])]));
  }

  function diffSyncPreview(snapshot, records, remote, merged = mergeState(snapshot, records, remote)) {
    const summarize = (snap, web) => Object.fromEntries(Object.entries(previewFields).filter(
      ([field]) => field === "mistakeTags" ? !!merged.web_records.mistakeTags :
        field !== "examSims" || merged.web_records.examSims?.length).map(([field, key]) => {
      const vocab = field === "vocabulary";
      const list = (snapshot, records) => vocab ? snapshot.vocabulary :
        field === "mistakeTags" ? Object.values(records[field] || {}) : records[field];
      const rows = list(merged.snapshot, merged.web_records);
      const previous = new Map(list(snap, web).map((row) => [key(row), row]));
      const comparable = (row) => vocab ? { ...row, tags: row.tags || [],
        stage: Number(row.stage) || 0, due: Number(row.due) || 0, updated_at: Number(row.updated_at) || 0,
        meaning: row.meaning || "", contexts: wordContexts(row.contexts).map((item) => JSON.stringify(stableRecord(item))).sort(),
      } : row;
      const counts = { added: 0, updated: 0 };
      for (const row of rows) {
        const prior = previous.get(key(row));
        if (!prior) counts.added++;
        else if (JSON.stringify(stableRecord(comparable(prior))) !== JSON.stringify(stableRecord(comparable(row)))) counts.updated++;
      }
      return [field, counts];
    }));
    return {
      incoming: summarize(normalizeSnapshot(snapshot), normalizeWebRecords(records)),
      outgoing: summarize(normalizeSnapshot(remote?.snapshot || remote), normalizeWebRecords(remote?.web_records)),
    };
  }

  // A wrong question can occur in both the desktop archive and web attempts.
  // Keep its identity even after mastery so a resolution counts as an update.
  function wrongIndex(snapshot, records) {
    const rows = new Map();
    const native = snapshot.study?.wrong_book || [];
    for (const item of native) {
      const { session_id, ...detail } = item;
      rows.set(item.uid, { detail: { first_wrong_at: null, last_wrong_at: null, ...detail } });
    }
    for (const attempt of records.attempts) {
      if (Number(attempt.is_correct) || (!attempt.chosen && !attempt.sim_id)) continue;
      const entry = rows.get(attempt.uid) || {};
      entry.count = (entry.count || 0) + 1;
      entry.last = Math.max(entry.last || 0, attempt.submitted_at || 0);
      rows.set(attempt.uid, entry);
    }
    const nativeMastery = native.map(row => {
      const time = row.updated_at || row.last_wrong_at;
      return { uid: row.uid, resolved: Boolean(row.resolved), updated_at: typeof time === "number" ? time : nativeStamp(time) };
    });
    for (const row of mergeMastery(records.mastery, nativeMastery)) {
      if (rows.has(row.uid)) rows.get(row.uid).mastery = row;
    }
    return rows;
  }

  function archiveOverview(snapshot, records, lastSyncAt = 0) {
    const web = normalizeWebRecords(records);
    const live = rows => rows.filter(row => !row.deleted).length;
    return {
      vocabulary: snapshot.vocabulary.length,
      wrong: [...wrongIndex(snapshot, web).values()].filter(row => !row.mastery?.resolved).length,
      mistakeTags: live(Object.values(web.mistakeTags || {})),
      compositions: web.compositions.filter(row => row.draft.trim()).length, examSims: web.examSims.length,
      videoLinks: live(web.videoLinks), highlights: live(web.highlights) + (snapshot.study?.text_marks?.length || 0),
      bytes: new TextEncoder().encode(JSON.stringify({snapshot, web_records:web})).byteLength,
      lastSyncAt,
    };
  }

  function previewBackup(snapshot, records, remote) {
    const merged = mergeState(snapshot, records, remote);
    const { incoming } = diffSyncPreview(snapshot, records, remote, merged);
    const before = normalizeWebRecords(records);
    const after = merged.web_records;
    const changes = (a, b) => {
      const result = { added: 0, updated: 0 };
      for (const [key, row] of b) {
        if (!a.has(key)) result.added++;
        else if (JSON.stringify(stableRecord(a.get(key))) !== JSON.stringify(stableRecord(row))) result.updated++;
      }
      return result;
    };
    incoming.wrong = changes(wrongIndex(snapshot, before), wrongIndex(merged.snapshot, after));
    for (const field of ["bookmarks", "notes", "attempts"]) {
      const index = rows => new Map(rows.map(row => [field === "attempts"
        ? JSON.stringify([row.uid, row.submitted_at || 0, row.chosen])
        : field === "bookmarks" ? bookmarkId(row) : row.uid || row.paper_key, row]));
      incoming[field] = changes(index(before[field]), index(after[field]));
    }
    const deleted = {};
    for (const key of ["videoLinks", "highlights", "mistakeTags"]) {
      const rows = group => Object.values(group[key] || {});
      const previous = new Set(rows(before).map(previewFields[key]));
      const live = new Set(rows(before).filter(row => !row.deleted).map(previewFields[key]));
      deleted[key] = rows(after).filter(row => row.deleted && live.has(previewFields[key](row))).length;
      // A tombstone received by a peer that never held the item has no visible addition.
      if (incoming[key]) incoming[key].added = rows(after).filter(row => !row.deleted && !previous.has(previewFields[key](row))).length;
    }
    incoming.highlights.added += Math.max(0, (merged.snapshot.study?.text_marks?.length || 0) -
      (snapshot.study?.text_marks?.length || 0));
    return { merged, incoming, deleted };
  }

  window.VerbaSyncMerge = {
    NATIVE_TABLES, normalizeSnapshot, normalizeWebRecords, mergeMastery, mergeCompositions, mergeHighlights,
    mergeState, wordContexts, diffSyncPreview, archiveOverview, previewBackup,
  };
})();
