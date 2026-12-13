// Only normalized fields cross the wire. Never navigate to user-provided URLs.
(function (root) {
  "use strict";
  const bv = /^BV[0-9A-Za-z]{10}$/;
  const video = /^https:\/\/(?:www|m)\.bilibili\.com\/video\/(BV[0-9A-Za-z]{10})\/?(?:\?([^#]*))?(?:#.*)?$/;
  const bounded = (n, lo, hi) => Number.isInteger(n) && n >= lo && n <= hi;
  const clean = (s, max) => typeof s === "string" && s.length <= max && !/[\x00-\x1f\x7f\uD800-\uDFFF]/u.test(s);

  function seconds(raw) {
    if (/^[0-9]{1,6}$/.test(raw)) return Number(raw);
    const parts = /^(?:([0-9]{1,6})h)?(?:([0-9]{1,6})m)?(?:([0-9]{1,6})s)?$/.exec(raw);
    if (!raw || !parts) return NaN;
    return Number(parts[1] || 0) * 3600 + Number(parts[2] || 0) * 60 + Number(parts[3] || 0);
  }

  function parse(input) {
    const text = input.trim();
    if (/^(?:https?:\/\/)?b23\.tv(?:\/|$)/i.test(text)) {
      throw new Error("短链接无法直接绑定，请在 B 站复制含 BV 号的完整链接。");
    }
    if (bv.test(text)) return { bvid: text, p: 1, t: 0 };
    const match = video.exec(text);
    if (!match || text.length > 4096 || /[\s\\\x00-\x1f\x7f]/.test(text)) {
      throw new Error("请输入 BV 号或完整的 B 站 HTTPS 视频链接。");
    }
    const args = new Map();
    for (const pair of (match[2] || "").split("&")) {
      const key = pair.split("=")[0];
      if (key !== "p" && key !== "t") continue;
      if (args.has(key) || !pair.includes("=")) throw new Error("分集或时间参数有误。");
      args.set(key, pair.slice(2));
    }
    const page = args.get("p") ?? "1", p = Number(page), t = seconds(args.get("t") ?? "0");
    if (!/^[0-9]{1,4}$/.test(page) || !bounded(p, 1, 1000) || !bounded(t, 0, 86400)) {
      throw new Error("分集须为 1–1000，起点须为 0–86400 秒或 1h2m3s 格式。");
    }
    return { bvid: match[1], p, t };
  }

  function normalize(v) {
    if (!v || typeof v.bvid !== "string" || !bv.test(v.bvid)) return null;
    const { bvid, p = 1, t = 0, title = "", uploader = "" } = v;
    if (!bounded(p, 1, 1000) || !bounded(t, 0, 86400) || !clean(title, 200) || !clean(uploader, 100)) return null;
    return { bvid, p, t, ...(title ? { title } : {}), ...(uploader ? { uploader } : {}) };
  }

  function record(raw) {
    const { key, updated_at, deleted } = raw || {};
    if (!clean(key, 620) || !/^(?:[qp]:.+|s:[^:]+:.+)$/.test(key) ||
        !Number.isFinite(updated_at) || updated_at < 0 || updated_at > 4102444800 || typeof deleted !== "boolean") return null;
    const fields = deleted ? {} : normalize(raw);
    return fields && { key, updated_at, deleted, ...fields };
  }

  function merge(rows, strict = false) {
    const result = new Map();
    const rank = r => [r.updated_at, r.deleted, r.bvid, r.p, r.t, r.title || "", r.uploader || ""];
    const invalid = () => { if (strict) throw new Error("web_records.videoLinks 含无效记录。"); };
    if (!Array.isArray(rows)) { invalid(); return []; }
    for (const raw of rows) {
      const row = record(raw);
      if (!row) { invalid(); continue; }
      const current = result.get(row.key);
      if (current) {
        const a = rank(row), b = rank(current);
        const i = a.findIndex((part, j) => part !== b[j]);
        if (i < 0 || a[i] < b[i]) continue;
      }
      result.set(row.key, row);
    }
    return [...result.values()].sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  }

  function scopes(paper, question) {
    const id = paper.paper_key, section = question?.section_id || question?.section || paper.section;
    return [
      ...(question?.uid ? [["q:" + question.uid, "本题"]] : []),
      ...(question && section ? [["s:" + id + ":" + section, "本大题"]] : []),
      ["p:" + id, "整卷"],
    ];
  }

  function resolve(paper, q, rows, index) {
    const choices = scopes(paper, q);
    const entry = index?.version === 1 && index.items?.[paper.paper_key];
    const fallback = { q: entry?.questions?.[q?.uid], s: entry?.sections?.[q?.section_id || q?.section || paper.section], p: entry?.paper };
    for (const [key, label] of choices) {
      const value = rows.find(row => row.key === key && !row.deleted);
      const clip = normalize(value);
      if (clip) return { clip, key, label: "我的绑定 · " + label };
    }
    for (const [key, label] of choices) {
      const clip = normalize(fallback[key[0]]);
      if (clip) return { clip, key, label: "讲解索引 · " + label };
    }
    return null;
  }

  function search(paper, q) {
    const exam = { cet4: "四级", cet6: "六级", kaoyan: "考研英语" }[paper.exam];
    const title = paper.title || paper.paper_key;
    const words = [exam && !title.includes(exam) ? exam : "", title, q?.section_title,
      q?.q_no ? "第" + q.q_no + "题" : "", "真题讲解"];
    const query = words.filter(Boolean).join(" ").replace(/[\uD800-\uDFFF]/gu, "�");
    return "https://search.bilibili.com/all?keyword=" + encodeURIComponent(query);
  }
  function url(v) { return "https://www.bilibili.com/video/" + v.bvid + "/?p=" + v.p + "&t=" + v.t; }

  root.VerbaVideo = { parse, normalize, merge, scopes, resolve, search, url };
})(typeof window === "undefined" ? globalThis : window);
