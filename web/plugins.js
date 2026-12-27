// On-demand plugin catalog, SHA-256 verified installer, built-in module toggles,
// and native interactive views for Verba Folio Web Edition.
(function (root) {
  "use strict";

  const STORAGE_KEY = "verba_folio_plugins_v1";
  const MODULES_KEY = "verba_folio_modules_v1";
  const PLANNER_KEY = "verba_folio_planner_checks_v1";
  const MIRROR_KEY = "verba_folio_plugin_mirror_v1";
  const BUNDLE_FORMAT = "verba-folio-plugin-bundle-1";
  const VALID_VIEWS = new Set(["lexicon", "guide", "grammar", "planner", "calculator"]);
  const REPO_SLUG = "dkvkvk/verba-folio";
  const MAX_FILE_BYTES = 5 * 1024 * 1024;

  const DEFAULT_REGISTRY_URLS = [
    `https://raw.githubusercontent.com/${REPO_SLUG}/main/plugins/registry.json`,
    `https://cdn.jsdelivr.net/gh/${REPO_SLUG}@main/plugins/registry.json`,
    "./plugins-registry.json",
  ];

  const DEFAULT_FILE_BASES = [
    "./plugins/",
    `https://raw.githubusercontent.com/${REPO_SLUG}/main/plugins/`,
    `https://cdn.jsdelivr.net/gh/${REPO_SLUG}@main/plugins/`,
  ];

  const OPTIONAL_MODULES = [
    { id: "studio", title: "写译专项", desc: "作文与翻译限时工坊、范文对照及五维自评" },
    { id: "analytics", title: "学情析微", desc: "备考准备度、热力图、成绩走势与速记册" },
    { id: "assistant", title: "AI 研习助教", desc: "自定义接口的真题解析、难句拆解与润色" },
  ];

  const CATEGORY_ORDER = ["词汇突破", "阅读精解", "写作翻译", "听力口语", "备考工具"];

  // Pure-JS FIPS 180-4 SHA-256 fallback so integrity verification works identically
  // in Node tests and insecure http://127.0.0.1 local previews without crypto.subtle.
  const SHA_K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);

  function sha256Pure(bytes) {
    const len = bytes.length;
    const bitLen = len * 8;
    const padLen = ((len + 9 + 63) & ~63);
    const buf = new Uint8Array(padLen);
    buf.set(bytes);
    buf[len] = 0x80;
    const view = new DataView(buf.buffer);
    view.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000), false);
    view.setUint32(padLen - 4, bitLen >>> 0, false);

    let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
    let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
    const w = new Uint32Array(64);
    const rotr = (v, n) => (v >>> n) | (v << (32 - n));

    for (let off = 0; off < padLen; off += 64) {
      for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
      for (let i = 16; i < 64; i++) {
        const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
      for (let i = 0; i < 64; i++) {
        const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        const ch = (e & f) ^ (~e & g);
        const t1 = (h + S1 + ch + SHA_K[i] + w[i]) >>> 0;
        const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0;
        d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
    }
    return [h0, h1, h2, h3, h4, h5, h6, h7].map((v) => v.toString(16).padStart(8, "0")).join("");
  }

  async function sha256Hex(bytes) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    try {
      if (typeof crypto !== "undefined" && crypto.subtle) {
        const digest = await crypto.subtle.digest("SHA-256", u8);
        return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
      }
    } catch { /* fallback to pure JS */ }
    return sha256Pure(u8);
  }

  function safeRelPath(rel) {
    if (typeof rel !== "string" || !rel || rel.length > 200) return false;
    if (rel.startsWith("/") || rel.startsWith("\\") || rel.includes("..") || rel.includes("\\")) return false;
    return /^[A-Za-z0-9._/-]+$/.test(rel);
  }

  function safePluginId(id) {
    return typeof id === "string" && /^[a-z0-9][a-z0-9-]{1,48}$/.test(id);
  }

  function validateMirrorBase(raw) {
    const clean = String(raw || "").trim();
    if (!clean) return "";
    let parsed;
    try {
      parsed = new URL(clean);
    } catch {
      throw new Error("镜像地址格式无效，请输入完整的 https:// 地址");
    }
    if (parsed.username || parsed.password) {
      throw new Error("镜像地址不允许包含账号凭证");
    }
    const isLocal = parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost";
    if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLocal)) {
      throw new Error("插件镜像仅支持 HTTPS（本机测试允许 localhost / 127.0.0.1）");
    }
    if (parsed.pathname.includes("..") || parsed.search || parsed.hash) {
      throw new Error("镜像基地址不能包含 ..、查询参数或锚点");
    }
    return parsed.href.replace(/\/+$/, "");
  }

  function compareSemver(a, b) {
    const pa = String(a || "0.0.0").split(".").map((n) => parseInt(n, 10) || 0);
    const pb = String(b || "0.0.0").split(".").map((n) => parseInt(n, 10) || 0);
    for (let i = 0; i < 3; i++) {
      if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
    }
    return 0;
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MiB`;
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function validateRegistry(raw) {
    if (!raw || typeof raw !== "object" || !Array.isArray(raw.plugins)) {
      throw new Error("插件目录格式无效");
    }
    const list = [];
    for (const item of raw.plugins) {
      if (!item || !safePluginId(item.id) || typeof item.name !== "string") continue;
      if (!Array.isArray(item.files) || !item.files.length) continue;
      if (!item.files.every((f) => safeRelPath(f.path) && Number.isFinite(f.bytes) && /^[a-f0-9]{64}$/i.test(String(f.sha256 || "")))) {
        continue;
      }
      list.push({
        id: item.id,
        name: item.name,
        version: String(item.version || "1.0.0"),
        category: String(item.category || "备考工具"),
        author: String(item.author || "Verba Folio Official"),
        tabTitle: String(item.tabTitle || item.name),
        tabDesc: String(item.tabDesc || item.description || ""),
        description: String(item.description || ""),
        view: String(item.view || "guide"),
        tags: Array.isArray(item.tags) ? item.tags.map(String) : [],
        guide: Array.isArray(item.guide) ? item.guide.map(String) : [],
        platforms: Array.isArray(item.platforms) ? item.platforms.map(String) : ["web", "desktop", "android"],
        totalBytes: Number(item.totalBytes) || item.files.reduce((s, f) => s + Number(f.bytes || 0), 0),
        entry: item.entry && typeof item.entry === "object" ? item.entry : { data: "data.json" },
        files: item.files.map((f) => ({ path: f.path, bytes: Number(f.bytes), sha256: String(f.sha256).toLowerCase() })),
      });
    }
    return {
      schemaVersion: Number(raw.schemaVersion) || 1,
      repository: String(raw.repository || REPO_SLUG),
      plugins: list,
    };
  }

  // Grammar clinic local analyzer (pure deterministic rules, zero network calls)
  const LOGIC_RE = /\b(although|though|whereas|while|however|nevertheless|nonetheless|therefore|thus|hence|consequently|because|since|unless|until|provided|despite|instead|rather than|moreover|furthermore|yet|but)\b/gi;
  const CLAUSE_RE = /\b(which|that|who|whom|whose|where|when|whereby|wherein|whether|what|whatever|whoever)\b/gi;

  function analyzeSentence(sentence) {
    const clean = String(sentence || "").trim();
    if (!clean) return { tokens: [], stats: { words: 0, logic: 0, clauses: 0, inserts: 0 }, advice: [] };
    const words = clean.split(/\s+/).filter(Boolean).length;
    const segments = [];
    // Mark parenthetical dash / comma segments conservatively
    const tokens = [];
    const master = /(\u2014[^—]{4,90}\u2014|\-\-[^-]{4,90}\-\-|\([^()]{4,90}\)|\b(?:although|though|whereas|while|however|nevertheless|nonetheless|therefore|thus|hence|consequently|because|since|unless|until|provided|despite|instead|rather than|moreover|furthermore|yet|but|which|that|who|whom|whose|where|when|whereby|wherein|whether|what|whatever|whoever)\b)/gi;
    let last = 0;
    let logic = 0, clauses = 0, inserts = 0;
    let m;
    while ((m = master.exec(clean)) !== null) {
      if (m.index > last) tokens.push({ kind: "plain", text: clean.slice(last, m.index) });
      const text = m[0];
      let kind = "plain";
      if (/^(\u2014|--|\()/.test(text)) {
        kind = "insert";
        inserts++;
      } else if (new RegExp(LOGIC_RE.source, "i").test(text)) {
        kind = "logic";
        logic++;
      } else if (new RegExp(CLAUSE_RE.source, "i").test(text)) {
        kind = "clause";
        clauses++;
      }
      tokens.push({ kind, text });
      last = master.lastIndex;
    }
    if (last < clean.length) tokens.push({ kind: "plain", text: clean.slice(last) });
    const advice = [];
    if (inserts > 0) advice.push(`识别到 ${inserts} 处破折号/括号插入语：第一遍阅读直接跳过，先连接前后主谓宾。`);
    if (clauses > 0) advice.push(`识别到 ${clauses} 个从句引导词：在每个从句处切分意群，先抓无引导词的主句谓语。`);
    if (logic > 0) advice.push(`识别到 ${logic} 个逻辑信号词：特别关注转折/让步后的真正作者态度与结论。`);
    if (words >= 28) advice.push(`全句共 ${words} 词，属于典型考研/六级长难句，建议按标点与引导词切分为 3–4 个意群顺译。`);
    if (!advice.length) advice.push("句式结构清晰，可直接按主谓宾顺序精读。");
    return { tokens, stats: { words, logic, clauses, inserts }, advice };
  }

  function createManager(options = {}) {
    const storage = options.storage || (typeof localStorage !== "undefined" ? localStorage : null);
    const fetcher = options.fetch || (typeof fetch !== "undefined" ? fetch.bind(globalThis) : null);
    // Keep an independently hosted copy on the catalog shipped with that release.
    const bundled = root.VerbaAssetsConfig?.selfHosted;
    const registryUrls = options.registryUrls || (bundled ? ["./plugins-registry.json"] : DEFAULT_REGISTRY_URLS);
    const fileBases = options.fileBases || (bundled ? ["./plugins/"] : DEFAULT_FILE_BASES);

    let catalog = { schemaVersion: 1, repository: REPO_SLUG, plugins: [] };
    let installed = {};
    let modules = {};
    let mirrorBase = "";
    let busy = new Set();
    let listeners = new Set();
    let initialized = false;
    let lastRefreshAt = 0;

    function loadPersisted() {
      if (!storage) return;
      try {
        const raw = storage.getItem(STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === "object") {
            if (parsed.installed && typeof parsed.installed === "object") installed = parsed.installed;
            if (parsed.catalog && Array.isArray(parsed.catalog.plugins)) {
              catalog = validateRegistry(parsed.catalog);
            }
            lastRefreshAt = Number(parsed.lastRefreshAt) || 0;
          }
        }
      } catch { /* ignore corrupted plugin cache */ }
      try {
        const rawMod = storage.getItem(MODULES_KEY);
        if (rawMod) {
          const parsed = JSON.parse(rawMod);
          if (parsed && typeof parsed === "object") modules = parsed;
        }
      } catch { /* ignore */ }
      try {
        const rawMirror = storage.getItem(MIRROR_KEY);
        if (rawMirror) mirrorBase = validateMirrorBase(rawMirror);
      } catch { mirrorBase = ""; }
    }

    function effectiveRegistryUrls() {
      return mirrorBase ? [`${mirrorBase}/registry.json`, ...registryUrls] : registryUrls;
    }

    function effectiveFileBases() {
      return mirrorBase ? [`${mirrorBase}/`, ...fileBases] : fileBases;
    }

    function getMirrorBase() {
      return mirrorBase;
    }

    function setMirrorBase(rawUrl) {
      const next = validateMirrorBase(rawUrl);
      mirrorBase = next;
      if (storage) {
        try {
          if (next) storage.setItem(MIRROR_KEY, next);
          else storage.removeItem(MIRROR_KEY);
        } catch { /* ignore */ }
      }
      emit();
      return mirrorBase;
    }

    function persist() {
      if (!storage) return;
      try {
        storage.setItem(STORAGE_KEY, JSON.stringify({
          schemaVersion: 1,
          lastRefreshAt,
          catalog,
          installed,
        }));
      } catch { /* storage quota handled gracefully */ }
    }

    function persistModules() {
      if (!storage) return;
      try {
        storage.setItem(MODULES_KEY, JSON.stringify(modules));
      } catch { /* ignore */ }
    }

    function emit() {
      for (const fn of listeners) {
        try { fn(); } catch { /* isolate listener */ }
      }
    }

    function onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    }

    async function loadBundledCatalog() {
      if (!fetcher) return catalog;
      try {
        const res = await fetcher("./plugins-registry.json", { cache: "no-cache" });
        if (!res.ok) return catalog;
        const parsed = validateRegistry(await res.json());
        // Merge with any newer cached remote catalog while never losing bundled plugins
        if (!catalog.plugins.length || parsed.plugins.length >= catalog.plugins.length) {
          const merged = new Map(parsed.plugins.map((p) => [p.id, p]));
          for (const existing of catalog.plugins) {
            const cur = merged.get(existing.id);
            if (!cur || compareSemver(existing.version, cur.version) > 0) {
              merged.set(existing.id, existing);
            }
          }
          catalog = { ...parsed, plugins: [...merged.values()].sort((a, b) => a.id.localeCompare(b.id)) };
          persist();
        }
      } catch { /* keep cached catalog */ }
      initialized = true;
      emit();
      return catalog;
    }

    async function refreshCatalog() {
      if (!fetcher) throw new Error("当前环境不支持网络请求");
      let lastError = null;
      for (const url of effectiveRegistryUrls()) {
        try {
          const sep = url.includes("?") ? "&" : "?";
          const res = await fetcher(`${url}${sep}t=${Date.now()}`, { cache: "no-store" });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const next = validateRegistry(await res.json());
          catalog = next;
          lastRefreshAt = Date.now();
          persist();
          emit();
          return { count: catalog.plugins.length, source: url };
        } catch (err) {
          lastError = err;
        }
      }
      throw lastError || new Error("无法连接插件目录源");
    }

    async function downloadVerifiedFile(pluginId, fileSpec) {
      if (!safePluginId(pluginId) || !safeRelPath(fileSpec.path)) {
        throw new Error(`插件文件路径非法：${fileSpec.path}`);
      }
      if (fileSpec.bytes > MAX_FILE_BYTES) {
        throw new Error(`插件文件超出大小限制：${fileSpec.path}`);
      }
      let lastError = null;
      for (const base of effectiveFileBases()) {
        const url = `${base.replace(/\/+$/, "")}/${pluginId}/${fileSpec.path}`;
        try {
          const res = await fetcher(url, { cache: "no-cache" });
          if (!res.ok) {
            lastError = new Error(`${url} 返回 HTTP ${res.status}`);
            continue;
          }
          const ab = await res.arrayBuffer();
          const bytes = new Uint8Array(ab);
          if (bytes.byteLength > MAX_FILE_BYTES) {
            throw new Error(`文件超出安全上限：${fileSpec.path}`);
          }
          if (bytes.byteLength !== fileSpec.bytes) {
            lastError = new Error(`文件大小校验失败 (${fileSpec.path}: 期望 ${fileSpec.bytes}B, 实际 ${bytes.byteLength}B)`);
            continue;
          }
          const digest = await sha256Hex(bytes);
          if (digest !== fileSpec.sha256.toLowerCase()) {
            lastError = new Error(`SHA-256 校验不匹配：${fileSpec.path}`);
            continue;
          }
          return new TextDecoder("utf-8").decode(bytes);
        } catch (err) {
          lastError = err;
        }
      }
      throw lastError || new Error(`无法下载插件文件：${fileSpec.path}`);
    }

    async function install(id) {
      const entry = catalog.plugins.find((p) => p.id === id);
      if (!entry) throw new Error(`目录中未找到插件：${id}`);
      if (busy.has(id)) return installed[id];
      busy.add(id);
      emit();
      try {
        const downloaded = {};
        for (const fileSpec of entry.files) {
          downloaded[fileSpec.path] = await downloadVerifiedFile(id, fileSpec);
        }
        const manifestText = downloaded["plugin.json"];
        const dataPath = entry.entry?.data || "data.json";
        const dataText = downloaded[dataPath];
        if (!manifestText || !dataText) throw new Error("插件缺少核心文件 plugin.json 或 data.json");
        const manifest = JSON.parse(manifestText);
        const data = JSON.parse(dataText);
        if (manifest.id !== id) throw new Error("插件清单 ID 不一致");
        const prev = installed[id];
        installed[id] = {
          id,
          version: entry.version,
          enabled: prev ? prev.enabled !== false : true,
          installedAt: Date.now(),
          manifest: { ...entry, ...manifest },
          data,
        };
        persist();
        emit();
        return installed[id];
      } finally {
        busy.delete(id);
        emit();
      }
    }

    async function exportBundle(id) {
      const rec = installed[id];
      if (!rec) throw new Error("该插件尚未安装，无法导出离线包");
      const dataText = JSON.stringify(rec.data || {});
      const digest = await sha256Hex(new TextEncoder().encode(dataText));
      return {
        format: BUNDLE_FORMAT,
        exportedAt: new Date().toISOString(),
        manifest: {
          id: rec.id,
          name: rec.manifest?.name || rec.id,
          version: rec.version || "1.0.0",
          category: rec.manifest?.category || "备考工具",
          author: rec.manifest?.author || "Verba Folio",
          tabTitle: rec.manifest?.tabTitle || rec.manifest?.name || rec.id,
          tabDesc: rec.manifest?.tabDesc || "",
          description: rec.manifest?.description || "",
          view: rec.manifest?.view || "guide",
          tags: Array.isArray(rec.manifest?.tags) ? rec.manifest.tags : [],
          guide: Array.isArray(rec.manifest?.guide) ? rec.manifest.guide : [],
          totalBytes: new TextEncoder().encode(dataText).byteLength,
          entry: { data: "data.json" },
        },
        data: rec.data || {},
        sha256: digest,
      };
    }

    async function importBundle(raw) {
      const rawText = typeof raw === "string" ? raw : JSON.stringify(raw);
      if (!rawText || new TextEncoder().encode(rawText).byteLength > MAX_FILE_BYTES) {
        throw new Error("离线插件包体积超出 5 MiB 安全限制");
      }
      const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
      if (!parsed || typeof parsed !== "object") throw new Error("离线插件包格式无效");
      const manifest = parsed.manifest;
      const data = parsed.data;
      if (!manifest || typeof manifest !== "object" || !data || typeof data !== "object" || Array.isArray(data)) {
        throw new Error("离线包缺少有效的 manifest 或 data 字段");
      }
      if (!safePluginId(manifest.id) || typeof manifest.name !== "string" || !manifest.name.trim()) {
        throw new Error("插件清单 ID 或名称非法");
      }
      const view = String(manifest.view || "guide");
      if (!VALID_VIEWS.has(view)) {
        throw new Error(`不支持的插件声明式视图类型：${view}`);
      }
      if (parsed.sha256) {
        const expected = String(parsed.sha256).toLowerCase();
        if (!/^[a-f0-9]{64}$/.test(expected)) throw new Error("离线包 SHA-256 摘要格式无效");
        const actual = await sha256Hex(new TextEncoder().encode(JSON.stringify(data)));
        if (actual !== expected) throw new Error("离线包 SHA-256 校验失败，文件可能已损坏或被篡改");
      }
      const id = manifest.id;
      const bytes = new TextEncoder().encode(JSON.stringify(data)).byteLength;
      const prev = installed[id];
      installed[id] = {
        id,
        version: String(manifest.version || "1.0.0"),
        enabled: prev ? prev.enabled !== false : true,
        installedAt: Date.now(),
        localImport: true,
        manifest: {
          id,
          name: manifest.name.trim(),
          version: String(manifest.version || "1.0.0"),
          category: String(manifest.category || "备考工具"),
          author: String(manifest.author || "本地导入"),
          tabTitle: String(manifest.tabTitle || manifest.name).trim(),
          tabDesc: String(manifest.tabDesc || manifest.description || ""),
          description: String(manifest.description || ""),
          view,
          tags: Array.isArray(manifest.tags) ? manifest.tags.map(String) : [],
          guide: Array.isArray(manifest.guide) ? manifest.guide.map(String) : [],
          totalBytes: Number(manifest.totalBytes) || bytes,
          entry: { data: "data.json" },
          files: [],
        },
        data,
      };
      persist();
      emit();
      return installed[id];
    }

    function uninstall(id) {
      if (!installed[id]) return false;
      delete installed[id];
      persist();
      emit();
      return true;
    }

    function setEnabled(id, enabled) {
      if (!installed[id]) return false;
      installed[id].enabled = Boolean(enabled);
      persist();
      emit();
      return true;
    }

    function list() {
      const seen = new Set();
      const rows = catalog.plugins.map((entry) => {
        seen.add(entry.id);
        const local = installed[entry.id] || null;
        return {
          ...entry,
          installed: Boolean(local),
          enabled: Boolean(local && local.enabled),
          installedVersion: local?.version || "",
          hasUpdate: Boolean(local && compareSemver(entry.version, local.version) > 0),
          busy: busy.has(entry.id),
        };
      });
      for (const [id, local] of Object.entries(installed)) {
        if (seen.has(id)) continue;
        rows.push({
          ...(local.manifest || {}),
          id,
          name: local.manifest?.name || id,
          version: local.version || "1.0.0",
          category: local.manifest?.category || "备考工具",
          tabTitle: local.manifest?.tabTitle || local.manifest?.name || id,
          tabDesc: local.manifest?.tabDesc || "",
          description: local.manifest?.description || "",
          view: local.manifest?.view || "guide",
          tags: local.manifest?.tags || [],
          guide: local.manifest?.guide || [],
          totalBytes: local.manifest?.totalBytes || 0,
          files: local.manifest?.files || [],
          installed: true,
          enabled: Boolean(local.enabled),
          installedVersion: local.version || "1.0.0",
          hasUpdate: false,
          busy: busy.has(id),
        });
      }
      return rows;
    }

    function enabledPlugins() {
      return list().filter((p) => p.installed && p.enabled);
    }

    function getInstalled(id) {
      return installed[id] || null;
    }

    async function upgradeAll() {
      const targets = list().filter((p) => p.hasUpdate);
      let updated = 0;
      for (const item of targets) {
        await install(item.id);
        updated++;
      }
      return updated;
    }

    function isModuleEnabled(id) {
      return modules[id] !== false;
    }

    function setModuleEnabled(id, enabled) {
      modules[id] = Boolean(enabled);
      persistModules();
      emit();
    }

    function setMinimalMode(minimal) {
      for (const mod of OPTIONAL_MODULES) {
        modules[mod.id] = !minimal;
      }
      persistModules();
      emit();
    }

    function isMinimalMode() {
      return OPTIONAL_MODULES.every((mod) => modules[mod.id] === false);
    }

    loadPersisted();

    return {
      OPTIONAL_MODULES,
      loadBundledCatalog,
      refreshCatalog,
      install,
      exportBundle,
      importBundle,
      uninstall,
      setEnabled,
      upgradeAll,
      getMirrorBase,
      setMirrorBase,
      list,
      enabledPlugins,
      getInstalled,
      isModuleEnabled,
      setModuleEnabled,
      setMinimalMode,
      isMinimalMode,
      onChange,
      get lastRefreshAt() { return lastRefreshAt; },
      get initialized() { return initialized; },
    };
  }

  // ---- UI Rendering Layer ----

  function copyText(text, toast) {
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(
        () => toast("已复制到剪贴板"),
        () => fallbackCopy(text, toast),
      );
    } else {
      fallbackCopy(text, toast);
    }
  }

  function fallbackCopy(text, toast) {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    try { document.execCommand("copy"); toast("已复制到剪贴板"); }
    catch { toast("复制失败，请手动选中复制"); }
    area.remove();
  }

  function openGuideDialog(item, manager, host) {
    let dialog = document.getElementById("plugin-guide-dialog");
    if (!dialog) {
      dialog = document.createElement("dialog");
      dialog.id = "plugin-guide-dialog";
      dialog.className = "quick-dialog plugin-guide-dialog";
      document.body.appendChild(dialog);
    }
    const steps = (item.guide || []).map((line) => `<li>${escapeHtml(line)}</li>`).join("");
    const files = (item.files || []).map((f) =>
      `<li><code>${escapeHtml(f.path)}</code> · ${formatBytes(f.bytes)} · <span class="mono">${escapeHtml(f.sha256.slice(0, 12))}…</span></li>`
    ).join("");
    const canExport = Boolean(manager && host && manager.getInstalled(item.id));
    dialog.innerHTML = `
      <div class="row space-between">
        <div>
          <span class="plugin-badge">${escapeHtml(item.category)}</span>
          <h2 class="card-title" style="margin-top:6px">${escapeHtml(item.name)}</h2>
        </div>
        <div class="row">
          ${canExport ? `<button class="btn-secondary" type="button" id="plugin-dialog-export">导出离线包</button>` : ""}
          <form method="dialog"><button class="btn-quiet" type="submit" autofocus>关闭</button></form>
        </div>
      </div>
      <p class="muted" style="margin:8px 0 12px">${escapeHtml(item.description)}</p>
      <h3 class="plugin-guide-sub">使用指南</h3>
      <ol class="plugin-guide-steps">${steps || "<li>安装并启用后，即可在左侧「扩展插件」栏直接打开使用。</li>"}</ol>
      ${files ? `<details class="plugin-manifest-details"><summary>包体积与 SHA-256 校验清单（共 ${formatBytes(item.totalBytes)}）</summary><ul>${files}</ul></details>` : ""}
    `;
    const expBtn = dialog.querySelector("#plugin-dialog-export");
    if (expBtn) {
      expBtn.onclick = async () => {
        try {
          const bundle = await manager.exportBundle(item.id);
          host.download(JSON.stringify(bundle, null, 2), `${item.id}-v${item.installedVersion || item.version}.vfplugin.json`, "application/json;charset=utf-8");
          host.toast(`已导出「${item.name}」离线插件包`);
        } catch (err) {
          host.toast(`导出失败：${err.message}`);
        }
      };
    }
    if (typeof dialog.showModal === "function") dialog.showModal();
  }

  function renderCenter(root, manager, host) {
    const ui = renderCenter._state || (renderCenter._state = { query: "", category: "全部", refreshing: false });
    const rows = manager.list();
    const installedCount = rows.filter((p) => p.installed).length;
    const enabledCount = rows.filter((p) => p.enabled).length;
    const updatesCount = rows.filter((p) => p.hasUpdate).length;

    const categories = ["全部", "已安装", ...CATEGORY_ORDER.filter((c) => rows.some((r) => r.category === c))];
    const q = ui.query.trim().toLowerCase();
    const filtered = rows.filter((item) => {
      if (ui.category === "已安装" && !item.installed) return false;
      if (ui.category !== "全部" && ui.category !== "已安装" && item.category !== ui.category) return false;
      if (!q) return true;
      const hay = `${item.name} ${item.tabTitle} ${item.category} ${item.description} ${(item.tags || []).join(" ")}`.toLowerCase();
      return hay.includes(q);
    });

    const minimal = manager.isMinimalMode();

    const catCount = (cat) => {
      if (cat === "全部") return rows.length;
      if (cat === "已安装") return installedCount;
      return rows.filter((r) => r.category === cat).length;
    };
    const mirrorBase = manager.getMirrorBase();

    root.innerHTML = `
      <div class="page-header">
        <div>
          <h1 class="page-title">插件中心</h1>
          <p class="page-sub">核心应用保持轻量，${rows.length} 款官方英语扩展均按需下载并经 SHA-256 校验，也支持自定义镜像源与离线包导入。</p>
        </div>
        <div class="row">
          ${updatesCount ? `<button class="btn-primary" type="button" id="plugins-upgrade-all">全部升级 (${updatesCount})</button>` : ""}
          <button class="btn-secondary" type="button" id="plugins-refresh" ${ui.refreshing ? "disabled" : ""}>${ui.refreshing ? "正在刷新…" : "刷新目录"}</button>
        </div>
      </div>

      <div class="metrics-grid plugin-metrics">
        <div class="metric-card"><div class="metric-value">${rows.length}</div><div class="metric-label">官方扩展库</div></div>
        <div class="metric-card"><div class="metric-value">${installedCount}</div><div class="metric-label">已按需安装</div></div>
        <div class="metric-card"><div class="metric-value">${enabledCount}</div><div class="metric-label">已挂载启用</div></div>
        <div class="metric-card"><div class="metric-value">${updatesCount}</div><div class="metric-label">待升级更新</div></div>
      </div>

      <section class="card plugin-toolbar">
        <div class="row space-between plugin-toolbar-top">
          <input id="plugins-search" class="input-control plugin-search" type="search" value="${escapeHtml(ui.query)}" placeholder="搜索插件名称、场景或标签…" aria-label="搜索插件" />
          <span class="muted plugin-count-hint">显示 ${filtered.length} / ${rows.length} 款扩展</span>
        </div>
        <div class="row plugin-cat-row" role="tablist" aria-label="插件分类">
          ${categories.map((cat) => `<button type="button" class="plugin-pill ${ui.category === cat ? "active" : ""}" data-plugin-cat="${escapeHtml(cat)}">${escapeHtml(cat)} <span class="mono">(${catCount(cat)})</span></button>`).join("")}
        </div>
      </section>

      <div class="plugin-grid">
        ${filtered.length ? filtered.map((item) => {
          const status = item.busy
            ? { text: "下载校验中…", cls: "is-busy" }
            : item.hasUpdate
              ? { text: `可升级 v${item.version}`, cls: "is-update" }
              : item.installed
                ? (item.enabled ? { text: "已启用", cls: "is-on" } : { text: "已停用", cls: "is-off" })
                : { text: "未安装", cls: "is-new" };
          return `
            <article class="card plugin-card" data-plugin-card="${escapeHtml(item.id)}">
              <div class="row space-between plugin-card-head">
                <div class="row plugin-card-meta">
                  <span class="plugin-badge">${escapeHtml(item.category)}</span>
                  <span class="muted mono">v${escapeHtml(item.installedVersion || item.version)}</span>
                  <span class="muted">${formatBytes(item.totalBytes)}</span>
                </div>
                <span class="plugin-status ${status.cls}">${escapeHtml(status.text)}</span>
              </div>
              <h2 class="plugin-card-title">${escapeHtml(item.name)}</h2>
              <p class="plugin-card-desc">${escapeHtml(item.description)}</p>
              <div class="row plugin-tags">
                ${(item.tags || []).slice(0, 4).map((t) => `<span class="plugin-tag">#${escapeHtml(t)}</span>`).join("")}
              </div>
              <div class="row plugin-card-actions">
                <button type="button" class="btn-quiet" data-plugin-guide="${escapeHtml(item.id)}">指南</button>
                ${!item.installed ? `
                  <button type="button" class="btn-primary" data-plugin-install="${escapeHtml(item.id)}" ${item.busy ? "disabled" : ""}>${item.busy ? "安装中…" : "下载安装"}</button>
                ` : `
                  ${item.enabled ? `<button type="button" class="btn-primary" data-plugin-open="${escapeHtml(item.id)}">打开使用</button>` : ""}
                  ${item.hasUpdate ? `<button type="button" class="btn-secondary" data-plugin-install="${escapeHtml(item.id)}" ${item.busy ? "disabled" : ""}>升级</button>` : ""}
                  <button type="button" class="btn-secondary" data-plugin-toggle="${escapeHtml(item.id)}">${item.enabled ? "停用" : "启用"}</button>
                  <button type="button" class="btn-quiet plugin-danger-btn" data-plugin-remove="${escapeHtml(item.id)}">卸载</button>
                `}
              </div>
            </article>`;
        }).join("") : `<section class="card" style="grid-column:1/-1"><p class="muted">没有找到符合条件的插件，试试清空搜索或切换分类。</p></section>`}
      </div>

      <details class="card plugin-source-card" ${mirrorBase ? "open" : ""}>
        <summary><strong>自定义插件镜像源与离线包导入</strong><span class="muted" style="margin-left:auto">${mirrorBase ? "已配置自定义源" : "默认：同源 → GitHub → jsDelivr"}</span></summary>
        <div class="plugin-source-body">
          <div class="plugin-source-block">
            <label for="plugins-mirror-input"><strong>优先镜像基地址</strong>（可选，留空走官方多源回退）</label>
            <div class="row" style="gap:8px;flex-wrap:wrap">
              <input id="plugins-mirror-input" class="input-control" style="flex:1 1 280px" type="url" value="${escapeHtml(mirrorBase)}" placeholder="https://your-r2-or-mirror.example.com/plugins" />
              <button type="button" class="btn-secondary" id="plugins-mirror-save">保存镜像</button>
              ${mirrorBase ? `<button type="button" class="btn-quiet" id="plugins-mirror-clear">恢复默认</button>` : ""}
            </div>
          </div>
          <div class="plugin-source-block">
            <strong>离线安装本地插件包（.vfplugin.json）</strong>
            <p class="muted" style="margin:2px 0 6px">无网环境可直接导入从另一台设备「指南 → 导出离线包」生成的声明式插件包，同样执行 SHA-256 与格式校验。</p>
            <input id="plugins-import-file" type="file" accept=".json,.vfplugin.json,application/json" aria-label="选择离线插件包" />
          </div>
        </div>
      </details>

      <section class="card plugin-modules-card">
        <div class="row space-between plugin-modules-head">
          <div>
            <h2 class="card-title">内置功能模块（精简模式）</h2>
            <p class="muted">只用背词和刷真题？可隐藏非核心栏目，让左侧导航栏保持极简清爽。</p>
          </div>
          <div class="row">
            <button type="button" class="${minimal ? "btn-primary" : "btn-secondary"}" id="modules-minimal-btn">切换精简基础版</button>
            <button type="button" class="${!minimal ? "btn-primary" : "btn-secondary"}" id="modules-full-btn">开启全部内置模块</button>
          </div>
        </div>
        <div class="plugin-module-list">
          ${manager.OPTIONAL_MODULES.map((mod) => {
            const on = manager.isModuleEnabled(mod.id);
            return `
              <label class="plugin-module-row">
                <div>
                  <strong>${escapeHtml(mod.title)}</strong>
                  <div class="muted">${escapeHtml(mod.desc)}</div>
                </div>
                <input type="checkbox" data-module-toggle="${escapeHtml(mod.id)}" ${on ? "checked" : ""} />
              </label>`;
          }).join("")}
        </div>
      </section>
    `;

    const rerender = () => renderCenter(root, manager, host);

    root.querySelector("#plugins-search").oninput = (e) => {
      ui.query = e.target.value;
      const pos = e.target.selectionStart;
      rerender();
      const next = root.querySelector("#plugins-search");
      if (next) { next.focus(); try { next.setSelectionRange(pos, pos); } catch {} }
    };

    root.querySelectorAll("[data-plugin-cat]").forEach((btn) => {
      btn.onclick = () => { ui.category = btn.dataset.pluginCat; rerender(); };
    });

    root.querySelector("#plugins-refresh").onclick = async () => {
      ui.refreshing = true;
      rerender();
      try {
        const res = await manager.refreshCatalog();
        host.toast(`插件目录已更新，共 ${res.count} 款官方扩展`);
      } catch (err) {
        host.toast(`刷新目录失败：${err.message || "请检查网络"}`);
      } finally {
        ui.refreshing = false;
        rerender();
      }
    };

    const upAll = root.querySelector("#plugins-upgrade-all");
    if (upAll) {
      upAll.onclick = async () => {
        try {
          const n = await manager.upgradeAll();
          host.toast(`已完成 ${n} 款插件升级`);
        } catch (err) {
          host.toast(`升级失败：${err.message}`);
        }
        rerender();
      };
    }

    root.querySelectorAll("[data-plugin-guide]").forEach((btn) => {
      btn.onclick = () => {
        const item = rows.find((r) => r.id === btn.dataset.pluginGuide);
        if (item) openGuideDialog(item, manager, host);
      };
    });

    const mirrorSave = root.querySelector("#plugins-mirror-save");
    if (mirrorSave) {
      mirrorSave.onclick = () => {
        const inp = root.querySelector("#plugins-mirror-input");
        try {
          const saved = manager.setMirrorBase(inp?.value || "");
          host.toast(saved ? `已设置优先镜像源：${saved}` : "已恢复官方默认多源下载");
          rerender();
        } catch (err) {
          host.toast(err.message || "镜像地址无效");
        }
      };
    }
    const mirrorClear = root.querySelector("#plugins-mirror-clear");
    if (mirrorClear) {
      mirrorClear.onclick = () => {
        manager.setMirrorBase("");
        host.toast("已恢复官方默认多源下载");
        rerender();
      };
    }
    const importInput = root.querySelector("#plugins-import-file");
    if (importInput) {
      importInput.onchange = async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          const text = await file.text();
          const rec = await manager.importBundle(text);
          host.toast(`已离线导入并启用「${rec.manifest.tabTitle || rec.manifest.name}」`);
          rerender();
        } catch (err) {
          host.toast(`离线导入失败：${err.message}`);
        } finally {
          importInput.value = "";
        }
      };
    }

    root.querySelectorAll("[data-plugin-install]").forEach((btn) => {
      btn.onclick = async () => {
        const id = btn.dataset.pluginInstall;
        rerender();
        try {
          const rec = await manager.install(id);
          host.toast(`已安装并启用「${rec.manifest.tabTitle || rec.manifest.name}」`);
        } catch (err) {
          host.toast(`安装失败：${err.message}`);
        }
        rerender();
      };
    });

    root.querySelectorAll("[data-plugin-open]").forEach((btn) => {
      btn.onclick = () => host.navigate(`plugin:${btn.dataset.pluginOpen}`);
    });

    root.querySelectorAll("[data-plugin-toggle]").forEach((btn) => {
      btn.onclick = () => {
        const id = btn.dataset.pluginToggle;
        const cur = manager.getInstalled(id);
        if (!cur) return;
        manager.setEnabled(id, !cur.enabled);
        host.toast(!cur.enabled ? "已停用插件" : "已启用并挂载至侧边栏");
        rerender();
      };
    });

    root.querySelectorAll("[data-plugin-remove]").forEach((btn) => {
      btn.onclick = () => {
        const id = btn.dataset.pluginRemove;
        manager.uninstall(id);
        host.toast("已卸载插件并清理本地缓存");
        rerender();
      };
    });

    root.querySelector("#modules-minimal-btn").onclick = () => {
      manager.setMinimalMode(true);
      host.toast("已切换为精简基础版（隐藏写译/析微/AI 栏目）");
      rerender();
    };
    root.querySelector("#modules-full-btn").onclick = () => {
      manager.setMinimalMode(false);
      host.toast("已开启全部内置学习模块");
      rerender();
    };
    root.querySelectorAll("[data-module-toggle]").forEach((box) => {
      box.onchange = () => {
        manager.setModuleEnabled(box.dataset.moduleToggle, box.checked);
        rerender();
      };
    });
  }

  // ---- 5 Native Interactive Plugin Workspace Renderers ----

  function renderPluginWorkspace(root, id, manager, host) {
    const rec = manager.getInstalled(id);
    if (!rec || !rec.enabled) {
      root.innerHTML = `
        <div class="page-header">
          <div><h1 class="page-title">扩展插件未就绪</h1><p class="page-sub">该插件尚未安装或已停用，请先在插件中心按需下载启用。</p></div>
          <button class="btn-primary" type="button" id="plugin-back-center">前往插件中心</button>
        </div>`;
      root.querySelector("#plugin-back-center").onclick = () => host.navigate("plugins");
      return;
    }

    const m = rec.manifest || {};
    const data = rec.data || {};
    const view = m.view || "guide";

    root.innerHTML = `
      <div class="page-header">
        <div>
          <div class="row" style="margin-bottom:4px">
            <span class="plugin-badge">${escapeHtml(m.category || "扩展插件")}</span>
            <span class="muted mono">v${escapeHtml(rec.version)}</span>
          </div>
          <h1 class="page-title">${escapeHtml(m.name || id)}</h1>
          <p class="page-sub">${escapeHtml(data.subtitle || m.tabDesc || "")}</p>
        </div>
        <div class="row">
          <button class="btn-quiet" type="button" id="plugin-open-guide">使用指南</button>
          <button class="btn-secondary" type="button" id="plugin-go-center">← 插件中心</button>
        </div>
      </div>
      <div id="plugin-body"></div>
    `;

    root.querySelector("#plugin-open-guide").onclick = () => openGuideDialog({ ...m, installed: true, installedVersion: rec.version }, manager, host);
    root.querySelector("#plugin-go-center").onclick = () => host.navigate("plugins");

    const body = root.querySelector("#plugin-body");
    if (view === "lexicon") renderLexiconView(body, id, m, data, host);
    else if (view === "guide") renderGuideView(body, id, m, data, host);
    else if (view === "grammar") renderGrammarView(body, data, host);
    else if (view === "planner") renderPlannerView(body, id, data, host);
    else if (view === "calculator") renderCalculatorView(body, data, host);
    else renderGuideView(body, id, m, data, host);
  }

  function renderLexiconView(body, id, manifest, data, host) {
    const items = Array.isArray(data.items) ? data.items : [];
    const groups = ["全部", ...new Set(items.map((i) => i.group).filter(Boolean))];
    const state = { mode: "browse", group: "全部", query: "", quiz: null };

    function startQuiz() {
      const pool = (state.group === "全部" ? items : items.filter((i) => i.group === state.group)).slice();
      for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
      }
      const questions = pool.slice(0, Math.min(10, pool.length)).map((item) => {
        const distractors = items.filter((x) => x !== item && x.meaning !== item.meaning)
          .sort(() => Math.random() - 0.5).slice(0, 3).map((x) => x.meaning);
        const options = [item.meaning, ...distractors].sort(() => Math.random() - 0.5);
        return { item, options, chosen: null };
      });
      state.quiz = { questions, index: 0, correct: 0 };
      state.mode = "quiz";
      draw();
    }

    function draw() {
      if (state.mode === "quiz" && state.quiz) {
        const { questions, index, correct } = state.quiz;
        if (!questions.length) { state.mode = "browse"; draw(); return; }
        const finished = index >= questions.length;
        if (finished) {
          body.innerHTML = `
            <section class="card plugin-quiz-card">
              <h2 class="card-title">本轮速测完成</h2>
              <p class="plugin-quiz-score">${correct} / ${questions.length}</p>
              <p class="muted">正确率 ${Math.round((correct / questions.length) * 100)}%，可以把错题或生疏词条加入个人词本持续复习。</p>
              <div class="row" style="margin-top:14px">
                <button type="button" class="btn-primary" id="pq-again">再来一轮</button>
                <button type="button" class="btn-secondary" id="pq-back">返回列表学习</button>
              </div>
            </section>`;
          body.querySelector("#pq-again").onclick = startQuiz;
          body.querySelector("#pq-back").onclick = () => { state.mode = "browse"; draw(); };
          return;
        }
        const q = questions[index];
        body.innerHTML = `
          <section class="card plugin-quiz-card">
            <div class="row space-between">
              <span class="plugin-badge">${escapeHtml(q.item.group || "自测")}</span>
              <span class="muted mono">第 ${index + 1} / ${questions.length} 题 · 已对 ${correct}</span>
            </div>
            <h2 class="plugin-quiz-term">${escapeHtml(q.item.term)}</h2>
            <div class="plugin-quiz-options">
              ${q.options.map((opt, idx) => {
                let cls = "btn-secondary plugin-quiz-opt";
                if (q.chosen !== null) {
                  if (opt === q.item.meaning) cls += " is-right";
                  else if (opt === q.chosen) cls += " is-wrong";
                }
                return `<button type="button" class="${cls}" data-opt="${idx}" ${q.chosen !== null ? "disabled" : ""}>${escapeHtml(opt)}</button>`;
              }).join("")}
            </div>
            ${q.chosen !== null ? `
              <div class="plugin-quiz-explain">
                <strong>${q.chosen === q.item.meaning ? "回答正确" : "正确答案：" + escapeHtml(q.item.meaning)}</strong>
                <p>${escapeHtml(q.item.detail || "")}</p>
                ${q.item.example ? `<p class="muted">${escapeHtml(q.item.example)}</p>` : ""}
                <div class="row" style="margin-top:10px">
                  <button type="button" class="btn-primary" id="pq-next">${index + 1 < questions.length ? "下一题" : "查看成绩"}</button>
                  <button type="button" class="btn-quiet" id="pq-collect">收入个人词本</button>
                </div>
              </div>` : ""}
            <div class="row" style="margin-top:14px">
              <button type="button" class="btn-quiet" id="pq-exit">退出自测</button>
            </div>
          </section>`;
        body.querySelectorAll("[data-opt]").forEach((btn) => {
          btn.onclick = () => {
            q.chosen = q.options[Number(btn.dataset.opt)];
            if (q.chosen === q.item.meaning) state.quiz.correct++;
            draw();
          };
        });
        const nextBtn = body.querySelector("#pq-next");
        if (nextBtn) nextBtn.onclick = () => { state.quiz.index++; draw(); };
        const colBtn = body.querySelector("#pq-collect");
        if (colBtn) colBtn.onclick = () => {
          const term = q.item.collectTerm || q.item.term;
          host.collectWord(term, `${q.item.meaning}｜${q.item.detail || ""}`, q.item.example || "", manifest.tabTitle || id);
        };
        body.querySelector("#pq-exit").onclick = () => { state.mode = "browse"; draw(); };
        return;
      }

      const q = state.query.trim().toLowerCase();
      const filtered = items.filter((item) => {
        if (state.group !== "全部" && item.group !== state.group) return false;
        if (!q) return true;
        return `${item.term} ${item.meaning} ${item.detail} ${item.example}`.toLowerCase().includes(q);
      });

      body.innerHTML = `
        <section class="card plugin-toolbar">
          <div class="row space-between plugin-toolbar-top">
            <input id="pl-search" class="input-control plugin-search" type="search" value="${escapeHtml(state.query)}" placeholder="搜索词条、释义、派生词或例句…" />
            <div class="row">
              <span class="muted">共 ${filtered.length} 条</span>
              ${host.collectWords ? `<button type="button" class="btn-secondary" id="pl-collect-batch" ${!filtered.length ? "disabled" : ""}>一键收入本组</button>` : ""}
              <button type="button" class="btn-primary" id="pl-quiz-btn" ${items.length < 4 ? "disabled" : ""}>快速自测</button>
            </div>
          </div>
          <div class="row plugin-cat-row">
            ${groups.map((g) => `<button type="button" class="plugin-pill ${state.group === g ? "active" : ""}" data-pl-group="${escapeHtml(g)}">${escapeHtml(g)}</button>`).join("")}
          </div>
        </section>
        <div class="plugin-lexicon-list">
          ${filtered.map((item, idx) => {
            const speakTarget = item.collectTerm || item.term;
            const collectTarget = item.collectTerm || item.term;
            const collected = host.hasWord(collectTarget);
            return `
              <article class="card plugin-entry-card">
                <div class="row space-between">
                  <div class="row" style="gap:8px;align-items:baseline;flex-wrap:wrap">
                    <span class="plugin-badge">${escapeHtml(item.group || "")}</span>
                    <strong class="plugin-entry-term">${escapeHtml(item.term)}</strong>
                  </div>
                  <div class="row">
                    <button type="button" class="btn-quiet" data-pl-speak="${idx}">听发音</button>
                    <button type="button" class="${collected ? "btn-quiet" : "btn-secondary"}" data-pl-collect="${idx}">${collected ? "已在词本" : "收入词本"}</button>
                  </div>
                </div>
                <p class="plugin-entry-meaning">${escapeHtml(item.meaning || "")}</p>
                ${item.detail ? `<p class="plugin-entry-detail">${escapeHtml(item.detail)}</p>` : ""}
                ${item.example ? `<blockquote class="plugin-entry-example">${escapeHtml(item.example)}</blockquote>` : ""}
              </article>`;
          }).join("") || `<section class="card"><p class="muted">没有匹配的词条。</p></section>`}
        </div>
      `;

      body.querySelector("#pl-search").oninput = (e) => {
        state.query = e.target.value;
        const pos = e.target.selectionStart;
        draw();
        const next = body.querySelector("#pl-search");
        if (next) { next.focus(); try { next.setSelectionRange(pos, pos); } catch {} }
      };
      body.querySelector("#pl-quiz-btn").onclick = startQuiz;
      const batchBtn = body.querySelector("#pl-collect-batch");
      if (batchBtn && host.collectWords) {
        batchBtn.onclick = () => {
          host.collectWords(filtered, manifest.tabTitle || id);
          draw();
        };
      }
      body.querySelectorAll("[data-pl-group]").forEach((btn) => {
        btn.onclick = () => { state.group = btn.dataset.plGroup; draw(); };
      });
      body.querySelectorAll("[data-pl-speak]").forEach((btn) => {
        btn.onclick = () => {
          const item = filtered[Number(btn.dataset.plSpeak)];
          if (item) host.speak(item.collectTerm || item.term);
        };
      });
      body.querySelectorAll("[data-pl-collect]").forEach((btn) => {
        btn.onclick = () => {
          const item = filtered[Number(btn.dataset.plCollect)];
          if (!item) return;
          const term = item.collectTerm || item.term;
          host.collectWord(term, item.meaning || item.detail || "", item.example || "", manifest.tabTitle || id);
          draw();
        };
      });
    }

    draw();
  }

  function renderGuideView(body, id, manifest, data, host) {
    const sections = Array.isArray(data.sections) ? data.sections : [];
    const groups = ["全部", ...new Set(sections.map((s) => s.group).filter(Boolean))];
    const state = { group: "全部", query: "" };
    const isTranslation = /translat|翻译/i.test(`${id} ${manifest?.name || ""}`);

    function draw() {
      const q = state.query.trim().toLowerCase();
      const filtered = sections.filter((s) => {
        if (state.group !== "全部" && s.group !== state.group) return false;
        if (!q) return true;
        return `${s.title} ${s.summary} ${(s.points || []).join(" ")}`.toLowerCase().includes(q);
      });

      body.innerHTML = `
        <section class="card plugin-toolbar">
          <div class="row space-between plugin-toolbar-top">
            <input id="pg-search" class="input-control plugin-search" type="search" value="${escapeHtml(state.query)}" placeholder="搜索模板、策略或关键表达…" />
            <span class="muted">共 ${filtered.length} 篇</span>
          </div>
          <div class="row plugin-cat-row">
            ${groups.map((g) => `<button type="button" class="plugin-pill ${state.group === g ? "active" : ""}" data-pg-group="${escapeHtml(g)}">${escapeHtml(g)}</button>`).join("")}
          </div>
        </section>
        <div class="plugin-guide-list">
          ${filtered.map((s, idx) => `
            <article class="card plugin-guide-card">
              <div class="row space-between">
                <div class="row">
                  <span class="plugin-badge">${escapeHtml(s.group || "")}</span>
                  ${s.badge ? `<span class="plugin-tag">${escapeHtml(s.badge)}</span>` : ""}
                </div>
                <div class="row">
                  ${host.sendToStudio ? `<button type="button" class="btn-primary" data-pg-handoff="${idx}">发送到写译工坊</button>` : ""}
                  <button type="button" class="btn-secondary" data-pg-copy="${idx}">复制内容</button>
                </div>
              </div>
              <h2 class="plugin-card-title" style="margin-top:8px">${escapeHtml(s.title)}</h2>
              <p class="plugin-entry-detail">${escapeHtml(s.summary || "")}</p>
              <ul class="plugin-guide-points">
                ${(s.points || []).map((pt) => `<li>${escapeHtml(pt)}</li>`).join("")}
              </ul>
            </article>
          `).join("") || `<section class="card"><p class="muted">没有匹配内容。</p></section>`}
        </div>
      `;

      body.querySelector("#pg-search").oninput = (e) => {
        state.query = e.target.value;
        const pos = e.target.selectionStart;
        draw();
        const next = body.querySelector("#pg-search");
        if (next) { next.focus(); try { next.setSelectionRange(pos, pos); } catch {} }
      };
      body.querySelectorAll("[data-pg-group]").forEach((btn) => {
        btn.onclick = () => { state.group = btn.dataset.pgGroup; draw(); };
      });
      body.querySelectorAll("[data-pg-copy]").forEach((btn) => {
        btn.onclick = () => {
          const s = filtered[Number(btn.dataset.pgCopy)];
          if (!s) return;
          const text = `${s.title}\n${s.summary || ""}\n\n${(s.points || []).join("\n")}`;
          copyText(text, host.toast);
        };
      });
      body.querySelectorAll("[data-pg-handoff]").forEach((btn) => {
        btn.onclick = () => {
          const s = filtered[Number(btn.dataset.pgHandoff)];
          if (!s || !host.sendToStudio) return;
          const prompt = `${s.title}\n${s.summary || ""}\n\n参考要点：\n${(s.points || []).map((pt, i) => `${i + 1}. ${pt}`).join("\n")}`;
          const starter = (s.points || []).join("\n\n");
          host.sendToStudio(s.title, prompt, starter, isTranslation ? "translation" : "writing");
        };
      });
    }

    draw();
  }

  function renderGrammarView(body, data, host) {
    const patterns = Array.isArray(data.patterns) ? data.patterns : [];
    const groups = ["全部", ...new Set(patterns.map((p) => p.group).filter(Boolean))];
    const state = { text: data.sampleSentence || "", group: "全部" };

    function drawOutput() {
      const box = body.querySelector("#grammar-output");
      const meta = body.querySelector("#grammar-meta");
      const adviceEl = body.querySelector("#grammar-advice");
      if (!box) return;
      const result = analyzeSentence(state.text);
      box.replaceChildren();
      for (const tok of result.tokens) {
        if (tok.kind === "plain") {
          box.appendChild(document.createTextNode(tok.text));
        } else {
          const mark = document.createElement("mark");
          mark.className = `grammar-mark grammar-${tok.kind}`;
          mark.textContent = tok.text;
          box.appendChild(mark);
        }
      }
      meta.textContent = `词数 ${result.stats.words} · 逻辑词 ${result.stats.logic} · 从句引导 ${result.stats.clauses} · 插入语 ${result.stats.inserts}`;
      adviceEl.innerHTML = result.advice.map((line) => `<li>${escapeHtml(line)}</li>`).join("");
    }

    function draw() {
      const filtered = state.group === "全部" ? patterns : patterns.filter((p) => p.group === state.group);
      body.innerHTML = `
        <section class="card grammar-lab">
          <div class="row space-between">
            <h2 class="card-title">长难句本地拆解实验室</h2>
            <div class="row grammar-legend">
              <span class="grammar-mark grammar-logic">逻辑转折/因果</span>
              <span class="grammar-mark grammar-clause">从句引导词</span>
              <span class="grammar-mark grammar-insert">插入隔断成分</span>
            </div>
          </div>
          <textarea id="grammar-input" class="input-control grammar-textarea" rows="3" placeholder="粘贴任意英文长难句，立即高亮主干逻辑、从句引导词与插入语…">${escapeHtml(state.text)}</textarea>
          <div class="row space-between" style="margin-top:10px">
            <span id="grammar-meta" class="muted"></span>
            <div class="row">
              <button type="button" class="btn-quiet" id="grammar-clear">清空</button>
              <button type="button" class="btn-secondary" id="grammar-copy">复制拆解笔记</button>
              ${host.sendToStudio ? `<button type="button" class="btn-secondary" id="grammar-handoff">去写译工坊仿写</button>` : ""}
              <button type="button" class="btn-primary" id="grammar-run">立即拆解</button>
            </div>
          </div>
          <div id="grammar-output" class="grammar-output" aria-live="polite"></div>
          <ul id="grammar-advice" class="plugin-guide-points"></ul>
        </section>

        <section class="card plugin-toolbar">
          <div class="row plugin-cat-row">
            ${groups.map((g) => `<button type="button" class="plugin-pill ${state.group === g ? "active" : ""}" data-gr-group="${escapeHtml(g)}">${escapeHtml(g)}</button>`).join("")}
          </div>
        </section>

        <div class="plugin-guide-list">
          ${filtered.map((p, idx) => `
            <article class="card plugin-guide-card">
              <div class="row space-between">
                <span class="plugin-badge">${escapeHtml(p.group)}</span>
                <button type="button" class="btn-secondary" data-gr-load="${idx}">载入实验室</button>
              </div>
              <h3 class="plugin-card-title" style="margin-top:8px">${escapeHtml(p.name)}</h3>
              <p class="mono plugin-formula">${escapeHtml(p.formula)}</p>
              <p class="plugin-entry-detail">${escapeHtml(p.tip)}</p>
              <blockquote class="plugin-entry-example">${escapeHtml(p.example)}</blockquote>
              <p class="muted">${escapeHtml(p.breakdown)}</p>
            </article>
          `).join("")}
        </div>
      `;
      drawOutput();
      body.querySelector("#grammar-input").oninput = (e) => { state.text = e.target.value; drawOutput(); };
      body.querySelector("#grammar-run").onclick = () => { drawOutput(); host.toast("已完成长难句结构标注"); };
      body.querySelector("#grammar-clear").onclick = () => {
        state.text = "";
        body.querySelector("#grammar-input").value = "";
        drawOutput();
      };
      body.querySelector("#grammar-copy").onclick = () => {
        const res = analyzeSentence(state.text);
        if (!state.text.trim()) { host.toast("请先输入英文句子"); return; }
        copyText(`原句：${state.text.trim()}\n统计：词数 ${res.stats.words} · 逻辑词 ${res.stats.logic} · 从句引导 ${res.stats.clauses} · 插入语 ${res.stats.inserts}\n建议：\n- ${res.advice.join("\n- ")}`, host.toast);
      };
      const ghBtn = body.querySelector("#grammar-handoff");
      if (ghBtn && host.sendToStudio) {
        ghBtn.onclick = () => {
          if (!state.text.trim()) { host.toast("请先输入或载入一个长难句"); return; }
          const res = analyzeSentence(state.text);
          host.sendToStudio("长难句仿写练习", `参考原句：\n${state.text.trim()}\n\n拆解提示：\n${res.advice.join("\n")}`, "", "writing");
        };
      }
      body.querySelectorAll("[data-gr-group]").forEach((btn) => {
        btn.onclick = () => { state.group = btn.dataset.grGroup; draw(); };
      });
      body.querySelectorAll("[data-gr-load]").forEach((btn) => {
        btn.onclick = () => {
          const pat = filtered[Number(btn.dataset.grLoad)];
          if (!pat) return;
          state.text = pat.example;
          const inp = body.querySelector("#grammar-input");
          inp.value = pat.example;
          drawOutput();
          inp.scrollIntoView({ behavior: "smooth", block: "center" });
        };
      });
    }

    draw();
  }

  function renderPlannerView(body, id, data, host) {
    const exams = data.exams || {};
    const phases = Array.isArray(data.phases) ? data.phases : [];
    let checks = {};
    try { checks = JSON.parse(localStorage.getItem(PLANNER_KEY) || "{}") || {}; } catch { checks = {}; }
    const saveChecks = () => { try { localStorage.setItem(PLANNER_KEY, JSON.stringify(checks)); } catch {} };
    const checkKey = (examKey, phId, idx) => (id === "exam-planner" ? `${examKey}:${phId}:${idx}` : `${id}:${examKey}:${phId}:${idx}`);

    const defaultExam = exams[host.exam()] ? host.exam() : Object.keys(exams)[0] || "cet6";
    const defaultDays = id === "sprint-7day-kit" ? 7 : Math.max(7, Math.min(365, host.daysLeft() || 60));
    const state = { exam: defaultExam, days: defaultDays, dailyMinutes: id === "sprint-7day-kit" ? 120 : 90 };

    function computeSchedule() {
      let cursor = 1;
      let remaining = state.days;
      return phases.map((ph, idx) => {
        const span = idx === phases.length - 1
          ? Math.max(1, remaining)
          : Math.max(1, Math.round(state.days * (ph.ratio || 0.25)));
        remaining = Math.max(1, remaining - span);
        const start = cursor;
        const end = Math.min(state.days, start + span - 1);
        cursor = end + 1;
        const actualDays = Math.max(1, end - start + 1);
        const totalHours = ((actualDays * state.dailyMinutes) / 60).toFixed(1);
        return { ...ph, start, end, actualDays, totalHours };
      });
    }

    function toMarkdown(schedule) {
      const ex = exams[state.exam] || { name: state.exam, focus: [] };
      const lines = [
        `# ${ex.name} · ${state.days} 天冲刺备考计划`,
        `- 每日投入：${state.dailyMinutes} 分钟（预计总投入 ${((state.days * state.dailyMinutes) / 60).toFixed(1)} 小时）`,
        `- 核心重点：${(ex.focus || []).join(" / ")}`,
        "",
      ];
      for (const ph of schedule) {
        lines.push(`## ${ph.name}（第 ${ph.start}–${ph.end} 天 · 共 ${ph.actualDays} 天 / ${ph.totalHours} 小时）`);
        lines.push(`> 目标：${ph.goal}`);
        for (const [i, t] of (ph.tasks || []).entries()) {
          const mark = checks[checkKey(state.exam, ph.id, i)] ? "x" : " ";
          lines.push(`- [${mark}] ${t}`);
        }
        lines.push("");
      }
      return lines.join("\n");
    }

    function draw() {
      const ex = exams[state.exam] || { name: state.exam, focus: [] };
      const schedule = computeSchedule();
      body.innerHTML = `
        <section class="card plugin-planner-controls">
          <div class="row" style="flex-wrap:wrap;gap:14px;align-items:end">
            <label>目标考试
              <select id="pp-exam" class="select-control">
                ${Object.entries(exams).map(([k, v]) => `<option value="${escapeHtml(k)}" ${k === state.exam ? "selected" : ""}>${escapeHtml(v.name)}</option>`).join("")}
              </select>
            </label>
            <label>距考天数
              <input id="pp-days" class="input-control" type="number" min="7" max="365" value="${state.days}" style="width:110px" />
            </label>
            <label>每日学习分钟
              <input id="pp-mins" class="input-control" type="number" min="20" max="360" step="10" value="${state.dailyMinutes}" style="width:120px" />
            </label>
            <div class="row">
              <button type="button" class="btn-secondary" id="pp-copy">复制 Markdown</button>
              <button type="button" class="btn-primary" id="pp-export">导出计划单</button>
            </div>
          </div>
          <div class="row plugin-tags" style="margin-top:12px">
            <span class="muted">核心主攻：</span>
            ${(ex.focus || []).map((f) => `<span class="plugin-badge">${escapeHtml(f)}</span>`).join("")}
          </div>
        </section>

        <div class="plugin-guide-list">
          ${schedule.map((ph) => `
            <section class="card plugin-guide-card">
              <div class="row space-between">
                <h2 class="plugin-card-title">${escapeHtml(ph.name)}</h2>
                <span class="plugin-badge">第 ${ph.start}–${ph.end} 天 · ${ph.totalHours} 小时</span>
              </div>
              <p class="muted" style="margin:6px 0 10px">${escapeHtml(ph.goal)}</p>
              <div class="plugin-checklist">
                ${(ph.tasks || []).map((t, i) => {
                  const key = checkKey(state.exam, ph.id, i);
                  return `<label class="plugin-check-row"><input type="checkbox" data-pp-check="${escapeHtml(key)}" ${checks[key] ? "checked" : ""} /><span>${escapeHtml(t)}</span></label>`;
                }).join("")}
              </div>
            </section>
          `).join("")}
        </div>
      `;

      body.querySelector("#pp-exam").onchange = (e) => { state.exam = e.target.value; draw(); };
      body.querySelector("#pp-days").onchange = (e) => { state.days = Math.max(7, Math.min(365, Number(e.target.value) || 60)); draw(); };
      body.querySelector("#pp-mins").onchange = (e) => { state.dailyMinutes = Math.max(20, Math.min(360, Number(e.target.value) || 90)); draw(); };
      body.querySelector("#pp-copy").onclick = () => copyText(toMarkdown(schedule), host.toast);
      body.querySelector("#pp-export").onclick = () => {
        host.download(toMarkdown(schedule), `verba-plan-${state.exam}-${state.days}d.md`, "text/markdown;charset=utf-8");
        host.toast("已导出 Markdown 冲刺计划单");
      };
      body.querySelectorAll("[data-pp-check]").forEach((box) => {
        box.onchange = () => { checks[box.dataset.ppCheck] = box.checked; saveChecks(); };
      });
    }

    draw();
  }

  function renderCalculatorView(body, data) {
    const models = Array.isArray(data.models) ? data.models : [];
    if (!models.length) { body.innerHTML = `<section class="card"><p class="muted">估分模型数据缺失。</p></section>`; return; }
    const state = { modelId: models[0].id, values: {} };

    function ensureValues(model) {
      if (!state.values[model.id]) {
        state.values[model.id] = Object.fromEntries(model.sections.map((s) => [s.id, Number(s.defaultValue || 0)]));
      }
      return state.values[model.id];
    }

    function draw() {
      const model = models.find((m) => m.id === state.modelId) || models[0];
      const vals = ensureValues(model);
      let total = 0;
      let weakest = null;
      const rows = model.sections.map((s) => {
        const v = Number(vals[s.id] ?? 0);
        const score = v * Number(s.weight || 1);
        const maxScore = Number(s.max || 0) * Number(s.weight || 1);
        const rate = maxScore > 0 ? score / maxScore : 1;
        total += score;
        if (!weakest || (maxScore - score) > (weakest.maxScore - weakest.score)) {
          weakest = { label: s.label, score, maxScore, gap: maxScore - score };
        }
        return { s, v, score, maxScore, rate };
      });
      const rounded = Math.round(total * 10) / 10;
      const status = rounded >= model.targetLine
        ? { text: `冲刺高分档（超目标线 ${(rounded - model.targetLine).toFixed(1)} 分）`, cls: "is-on" }
        : rounded >= model.passLine
          ? { text: `已过基准线（距高分目标差 ${(model.targetLine - rounded).toFixed(1)} 分）`, cls: "is-update" }
          : { text: `距基准线 ${model.passLine} 还差 ${(model.passLine - rounded).toFixed(1)} 分`, cls: "is-off" };

      body.innerHTML = `
        <section class="card plugin-toolbar">
          <div class="row space-between">
            <div class="row plugin-cat-row">
              ${models.map((m) => `<button type="button" class="plugin-pill ${m.id === model.id ? "active" : ""}" data-sc-model="${escapeHtml(m.id)}">${escapeHtml(m.name)}</button>`).join("")}
            </div>
            <button type="button" class="btn-quiet" id="sc-reset">重置默认值</button>
          </div>
        </section>

        <section class="card plugin-score-hero">
          <div class="row space-between" style="flex-wrap:wrap;gap:12px">
            <div>
              <div class="muted">预估折合总分</div>
              <div class="plugin-score-big mono">${rounded.toFixed(1)} <small>/ ${model.total}</small></div>
            </div>
            <span class="plugin-status ${status.cls}">${escapeHtml(status.text)}</span>
          </div>
          <progress class="plugin-score-bar" max="${model.total}" value="${Math.min(rounded, model.total)}"></progress>
          ${weakest ? `<p class="plugin-entry-detail">优先提分项：<strong>${escapeHtml(weakest.label)}</strong>（当前失分约 ${weakest.gap.toFixed(1)} 分，建议集中刷专项真题）。</p>` : ""}
          <p class="muted" style="margin-top:6px">${escapeHtml(model.note || "")}</p>
        </section>

        <section class="card plugin-score-grid">
          ${rows.map(({ s, v, score, maxScore }) => `
            <div class="plugin-score-row">
              <div class="row space-between">
                <label for="sc-${escapeHtml(s.id)}"><strong>${escapeHtml(s.label)}</strong></label>
                <span class="mono"><strong>${score.toFixed(1)}</strong> / ${maxScore.toFixed(1)}（输入 ${v} / ${s.max}）</span>
              </div>
              <input id="sc-${escapeHtml(s.id)}" type="range" min="0" max="${s.max}" step="${s.step || 1}" value="${v}" data-sc-input="${escapeHtml(s.id)}" />
            </div>
          `).join("")}
        </section>
      `;

      body.querySelectorAll("[data-sc-model]").forEach((btn) => {
        btn.onclick = () => { state.modelId = btn.dataset.scModel; draw(); };
      });
      body.querySelector("#sc-reset").onclick = () => {
        delete state.values[model.id];
        draw();
      };
      body.querySelectorAll("[data-sc-input]").forEach((inp) => {
        inp.oninput = (e) => {
          vals[inp.dataset.scInput] = Number(e.target.value);
          draw();
        };
      });
    }

    draw();
  }

  function applySidebar(manager, activePage, navigate) {
    // 1. Toggle optional built-in modules
    for (const mod of manager.OPTIONAL_MODULES) {
      const btn = document.querySelector(`.nav-item[data-page="${mod.id}"]`);
      if (btn) btn.hidden = !manager.isModuleEnabled(mod.id);
    }

    // 2. Update plugin center badge count
    const centerBtn = document.querySelector('.nav-item[data-page="plugins"]');
    const enabled = manager.enabledPlugins();
    if (centerBtn) {
      let countEl = centerBtn.querySelector(".nav-pill-count");
      if (!countEl) {
        countEl = document.createElement("span");
        countEl.className = "nav-pill-count";
        centerBtn.appendChild(countEl);
      }
      countEl.textContent = enabled.length ? String(enabled.length) : "";
      countEl.hidden = !enabled.length;
    }

    // 3. Dynamically mount enabled plugins into #nav-plugins
    const section = document.getElementById("nav-plugins");
    const listEl = document.getElementById("nav-plugins-items");
    if (!section || !listEl) return;
    section.hidden = !enabled.length;
    listEl.innerHTML = enabled.map((p) => {
      const pageKey = `plugin:${p.id}`;
      return `<button class="nav-item ${activePage === pageKey ? "active" : ""}" data-page="${escapeHtml(pageKey)}" type="button">
        <svg class="nav-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2 4 6.5v11L12 22l8-4.5v-11L12 2Z"/><path d="M12 22v-9.5M20 6.5 12 12.5 4 6.5"/></svg>
        <span>${escapeHtml(p.tabTitle || p.name)}</span>
      </button>`;
    }).join("");
    listEl.querySelectorAll(".nav-item").forEach((btn) => {
      btn.onclick = () => navigate(btn.dataset.page);
    });
  }

  root.VerbaPlugins = {
    STORAGE_KEY,
    MODULES_KEY,
    MIRROR_KEY,
    OPTIONAL_MODULES,
    sha256Hex,
    safeRelPath,
    safePluginId,
    validateMirrorBase,
    compareSemver,
    validateRegistry,
    analyzeSentence,
    createManager,
    renderCenter,
    renderPluginWorkspace,
    applySidebar,
  };
})(typeof window !== "undefined" ? window : globalThis);
