// Access tokens, passphrases and bodies stay in memory. Optional browser refresh uses HttpOnly.
(function (root) {
  "use strict";
  const sync = root.VerbaSync, codec = root.VerbaSyncEnvelope;
  const limit = 9 * 1024 * 1024;
  const bytes = new TextEncoder();
  const object = value => value && typeof value === "object" && !Array.isArray(value);
  const requireThat = (ok, message = "云端响应无效，未覆盖档案。") => { if (!ok) throw new Error(message); };
  const token = text => typeof text === "string" && /^[a-zA-Z0-9_-]{32,128}$/.test(text);
  const strong = tag => typeof tag === "string" && /^"[0-9a-f]{32}"$/.test(tag);
  const id = value => typeof value === "string" && /^[a-f0-9]{32}$/.test(value);
  const hosted = "https://red2blue.xyz";
  const pages = "https://dkvkvk.github.io";

  // A copy on another origin must not silently point at our server.
  function defaultService(location) {
    return location?.origin === hosted || (location?.origin === pages &&
      location.pathname.startsWith("/verba-folio/")) ? hosted : "";
  }

  function temporaryLogin(location, address) {
    // The Pages mirror cannot persist the hosted service's SameSite=Strict cookie.
    try { return location?.origin === pages && endpoint(address) === hosted + "/v1"; }
    catch { return false; }
  }

  function endpoint(raw) {
    let url;
    try { url = new URL(raw.trim()); } catch { /* Report a safe message below. */ }
    requireThat(url && !url.username && !url.password && !url.search && !url.hash &&
      ["/", "/v1", "/v1/"].includes(url.pathname) && (url.protocol === "https:" ||
        (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))),
    "请输入独立的 HTTPS 同步地址。本机调试可用 http://127.0.0.1:8787。");
    return url.origin + "/v1";
  }

  class CloudError extends Error {
    constructor(code, retry = 0, detail = "") {
      super(({
        approval_pending: "请先在原设备核对名称并批准，再点「完成配对」。",
        invalid_credential: "邀请码或恢复码无效，或已过期。",
        wrong_password: "当前密码不正确，账号未删除。",
        account_required: "请用用户名和密码登录后再删除账号。",
        pairing_expired: "配对已失效，请在原设备重新生成配对码。",
        archive_limit: "试用档案已满，未创建新档案。",
        invalid_login: "用户名或登录密码不正确，请重试。",
        email_required: "注册需要验证邮箱，请重新打开注册页。",
        email_format: "请填写有效的邮箱地址。",
        invalid_invite: "邀请码无效或已过期，请核对。",
        invalid_email_code: "邮箱验证码无效或已过期，请核对最新邮件。",
        mail_limit: "发送次数已达上限，请稍后重试。",
        mail_unavailable: "邮件服务暂时不可用，请稍后重试。",
        username_format: "用户名用 3–32 个汉字、字母、数字、下划线或短横线。",
        password_length: "登录密码需要 6–128 个字符。",
        passphrase_required: "另一台设备已设置原同步口令，请重新登录。",
        sync_key_unavailable: "云端暂时无法打开档案，记录已保存在本机。",
        registration_failed: "注册未完成，请核对用户名和邀请或恢复信息。",
      })[detail] || ({
        editing: "正在编辑，完成后将继续自动同步。",
        0: "暂时连不上同步服务，进度已留在本机。恢复联网后可重试。",
        401: "登录已过期或设备已撤销，请重新登录。",
        403: "当前网页来源未获授权，请检查同步服务设置。",
        409: "设备或请求状态已更改，请刷新后重试。",
        412: "其他设备正在更新，本地已保存，请重试合并。",
        413: "档案超过 9 MiB，请先导出文件备份。",
        429: "请求较多，请稍后重试。",
      })[code] || "同步服务未完成请求，本机记录已保留。");
      this.code = code;
      this.retry = retry;
      this.revoked = code === 401 && detail === "sign_in_again";
      this.unknownDevice = code === 404 && detail === "unknown_device";
    }
  }

  async function readJSON(res, max) {
    requireThat(res.headers.get("content-type")?.split(";")[0].trim() === "application/json" && res.body);
    const reader = res.body.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let size = 0, text = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > max) throw new CloudError(413);
        text += decoder.decode(value, { stream: true });
      }
      return codec.parseRemoteJSON(text + decoder.decode());
    } finally { await reader.cancel().catch(() => {}); }
  }

  function connect(url, transport = fetch) {
    const base = endpoint(url);
    let grant, ticket, expires = 0, cached, pending, accountKey, closed = false;
    let refreshing, browser = false;
    const lifetime = new AbortController();
    function accept(data, remembered = false) {
      requireThat(!closed && token(data?.access) && (remembered ? !data.refresh : token(data.refresh)) && id(data.archive) && id(data.device) &&
        Number.isSafeInteger(data.expires_in) && data.expires_in > 0);
      requireThat(!grant || (data.archive === grant.archive && data.device === grant.device));
      requireThat(data.sync_mode === undefined || ["account", "passphrase"].includes(data.sync_mode));
      requireThat(!grant?.sync_mode || grant.sync_mode === data.sync_mode, "档案同步方式已变化，请重新登录。");
      const { recovery, ...session } = data;
      browser = remembered;
      grant = session;
      expires = Date.now() + data.expires_in * 1000;
      ticket = null;
      return recovery;
    }
    const sessionLock = task => root.navigator?.locks
      ? root.navigator.locks.request("vf-session:" + base, task) : task();
    async function renew(remember) {
      const body = grant?.refresh ? { refresh: grant.refresh } : grant ? { device: grant.device } : {};
      // Retain only the unfinished request ID across tabs. The matching HttpOnly
      // cookie is required even if the tab that initiated the request disappears.
      const key = "vf-pending-refresh:" + base;
      let nonce;
      if (remember && !body.refresh) {
        try {
          const pending = root.localStorage.getItem(key);
          nonce = id(pending) ? pending : crypto.randomUUID().replaceAll("-", "");
          root.localStorage.setItem(key, nonce);
        } catch { /* Storage may be disabled on a public computer. */ }
      }
      const headers = nonce ? { "Idempotency-Key": nonce } : {};
      const response = await request(remember ? "/session/browser" : "/session/refresh", "POST", body, false, headers);
      accept(response.data, remember);
      if (remember) {
        try {
          if (!nonce || root.localStorage.getItem(key) === nonce) root.localStorage.removeItem(key);
        } catch { /* No persistent state available. */ }
      }
    }
    async function refresh(remember = browser) {
      if (!refreshing) {
        refreshing = (remember ? sessionLock(() => renew(true)) : renew(false)).finally(() => { refreshing = null; });
      }
      await refreshing;
    }
    async function request(path, method = "GET", content, auth = true, headers = {}, archive = false, beforeSend, retried = false) {
      requireThat(!closed, "设备已退出。");
      if (auth) {
        requireThat(grant, "请先配对。");
        if (!retried && Date.now() >= expires - 15000) await refresh();
        requireThat(!closed, "设备已退出。");
        headers.Authorization = "Bearer " + grant.access;
      }
      const controller = new AbortController();
      const stop = () => controller.abort();
      lifetime.signal.addEventListener("abort", stop, { once: true });
      const timer = setTimeout(stop, 45000);
      try {
        let body;
        if (content !== undefined) {
          body = JSON.stringify(content);
          requireThat(bytes.encode(body).length <= (archive ? limit : 8192), "请求过大，请改用文件备份。");
          headers["Content-Type"] = "application/json";
        }
        const cookie = path === "/session/browser" || browser && (path === "/session" || path === "/accounts/delete");
        if (cookie) headers["X-Verba-Web"] = "1";
        beforeSend?.();
        const response = await transport(base + path, { method, headers, body, signal: controller.signal,
          credentials: cookie ? "include" : "omit", referrerPolicy: "no-referrer", cache: "no-store", redirect: "error" });
        const status = response.status, tag = response.headers.get("ETag");
        if (archive && method === "GET") {
          if (status === 304) {
            requireThat(path === "/archive" && tag === headers["If-None-Match"] && strong(tag));
            return { status, tag };
          }
          if (status === 204) {
            requireThat(path === "/archive" && response.headers.get("X-Archive-State") === "empty");
            return { status, tag: null, data: null };
          }
        }
        if (status !== 200) {
          if (status === 401 && auth && browser && !retried) {
            // Keep the retried request in the same lock. A second tab must not
            // rotate our new access token between renewal and the retry.
            return sessionLock(async () => {
              if (headers.Authorization === "Bearer " + grant?.access) await renew(true);
              return request(path, method, content, auth, headers, archive, beforeSend, true);
            });
          }
          const reason = await readJSON(response, 8192).catch(() => null);
          throw new CloudError(status, Math.min(3600, Number(response.headers.get("Retry-After")) || 0), reason?.error);
        }
        if (archive) requireThat(strong(tag));
        const data = await readJSON(response, archive && method === "GET" ? limit : 65536);
        requireThat(object(data) && !closed);
        return { status, tag, data };
      } catch (error) {
        if (error instanceof TypeError || error.name === "AbortError") throw new CloudError(0);
        throw error;
      } finally {
        clearTimeout(timer);
        lifetime.signal.removeEventListener("abort", stop);
      }
    }

    function close() {
      closed = true;
      lifetime.abort();
      grant = cached = ticket = pending = accountKey = null;
    }
    return {
      base,
      get account() { return grant?.archive; },
      get username() { return grant?.username || ""; },
      get mode() { return grant?.sync_mode; },
      async accountSecret() {
        requireThat(grant?.sync_mode === "account");
        if (!accountKey) {
          const { data } = await request("/archive/key");
          const valid = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
          requireThat(data.archive === grant?.archive && valid(data.key) && valid(data.key_id));
          const hash = await crypto.subtle.digest("SHA-256", bytes.encode(data.key));
          requireThat(!closed && Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, "0")).join("") === data.key_id);
          accountKey = data;
        }
        return accountKey.key;
      },
      get device() { return grant?.device; },
      get awaiting() { return !!ticket; },
      get remembered() { return browser; },
      acknowledge() { pending = null; },
      remember: () => refresh(true),
      close,
      async emailRequired() {
        try {
          const { data } = await request("/accounts/registration", "GET", undefined, false);
          requireThat(typeof data.email_required === "boolean");
          return data.email_required;
        } catch (error) {
          if (error.code === 404 || error.code === 405) return false;
          throw error;
        }
      },
      async emailCode(code, email) {
        const { data } = await request("/accounts/email-code", "POST", { code, email }, false);
        requireThat(data.ok === true);
      },
      async signIn(username, password, name, code, email, pin) {
        requireThat(!grant && username && password && name, "请填写用户名、登录密码和设备名称。");
        const data = { username, password, name };
        if (code !== undefined) {
          requireThat(code, "注册需要邀请码，重设登录密码需要恢复码。");
          data.code = code;
          if (email && code.startsWith("invite-")) {
            data.email = email;
            data.email_code = pin;
          }
        }
        return accept((await request("/accounts/" + (code ? "register" : "login"), "POST", data, false)).data);
      },
      async join(code, name) {
        requireThat(!grant && code && name.trim(), "请填写设备名称和邀请码、配对码或恢复码。");
        if (/^[0-9a-f]{12}$/i.test(code)) {
          const { data } = await request("/pairings/claim", "POST", { code: code.toUpperCase(), name }, false);
          requireThat(token(data.ticket));
          ticket = data.ticket;
          return;
        }
        return accept((await request("/pairings", "POST", { code, name }, false)).data);
      },
      async complete() {
        requireThat(ticket);
        accept((await request("/pairings/complete", "POST", { ticket }, false)).data);
      },
      async pair() { return (await request("/pairings", "POST", {})).data.code; },
      async devices() {
        const data = (await request("/devices")).data;
        requireThat(Array.isArray(data?.devices) && data.devices.every(item => id(item?.id) &&
          typeof item.name === "string" && item.name.trim() && [...item.name].length <= 48 &&
          Number.isSafeInteger(item.seen) && item.seen > 0 && item.seen < 253402300800));
        const ids = new Set(data.devices.map(item => item.id));
        requireThat(ids.has(grant?.device) && ids.size === data.devices.length);
        return data;
      },
      async approve(key) { requireThat(id(key)); await request("/pairings/approve", "POST", { id: key }); },
      async revoke(key) {
        requireThat(id(key) && key !== grant?.device, "请用退出登录来退出当前设备。");
        const { data } = await request("/devices/" + key, "DELETE");
        requireThat(data.ok === true, "未确认退出成功，请重新查看登录设备。");
      },
      async deleteAccount(password) {
        const { data } = await request("/accounts/delete", "POST", { password });
        requireThat(data.ok === true, "未确认删除成功，请重新登录核对。");
        close();
      },
      async logout() { try { if (grant) await request("/session", "DELETE"); } finally { close(); } },
      async history() { return (await request("/versions")).data.versions; },
      async pull(secret, version) {
        if (version !== undefined) requireThat(Number.isSafeInteger(version) && version > 0);
        const path = version ? "/versions/" + version : "/archive";
        const headers = !version && cached?.tag ? { "If-None-Match": cached.tag } : {};
        let result = await request(path, "GET", undefined, true, headers, true);
        if (result.status === 304) result = cached;
        if (result.status === 204) {
          requireThat(!cached?.tag, "已建立的云档案意外变空，请先检查服务。");
          return { tag: null, payload: null };
        }
        requireThat(result.data?.format === sync.ENCRYPTED_FORMAT, "只接受已加密的 Verba 云档案。");
        const payload = validate(await sync.decryptPayload(result.data, secret));
        if (!version) cached = result;
        return { tag: result.tag, payload };
      },
      async prepare(payload, secret, tag) {
        requireThat(!closed && secret?.trim() && (tag === null || strong(tag)));
        const signature = business(payload);
        if (pending && pending.tag === tag && pending.signature === signature && pending.secret === secret) return pending;
        // encryptPayload checks the actual serialized envelope against the wire limit.
        const wire = await sync.encryptPayload(validate(payload), secret);
        requireThat(!closed && wire.format === sync.ENCRYPTED_FORMAT);
        return { wire, tag, secret, signature, key: crypto.randomUUID() };
      },
      async push(prepared, current) {
        const { tag, wire, key } = prepared;
        requireThat(wire.format === sync.ENCRYPTED_FORMAT && (tag === null || strong(tag)));
        const headers = { "Idempotency-Key": key, ...(tag ? { "If-Match": tag } : { "If-None-Match": "*" }) };
        if (accountKey && prepared.secret === accountKey.key) headers["X-Verba-Key-Id"] = accountKey.key_id;
        const result = await request("/archive", "PUT", wire, true, headers, true, () => {
          requireThat(current(), "保存过程中记录已变化，待重新同步。");
          // Only an attempted PUT needs replay protection, including after a lost response.
          pending = prepared;
        });
        requireThat(Number.isSafeInteger(result.data.version) && result.data.version > 0);
        cached = { data: wire, tag: result.tag };
        pending = null;
        return result.tag;
      },
    };
  }

  const keys = {
    vocabulary: r => root.VerbaVocabCore.wordKey(r.term),
    highlights: r => JSON.stringify([r.paper_key, r.id]),
    compositions: r => JSON.stringify([r.paper_key, r.uid]),
    videoLinks: r => r.key, mistakeTags: r => r.uid, mastery: r => r.uid, examSims: r => r.id,
    notes: r => r.uid || r.paper_key, bookmarks: r => r.uid || r.paper_key + "::" + (r.q_no ?? ""),
    attempts: r => JSON.stringify([r.uid, r.submitted_at || 0, r.chosen]),
  };
  function validate(data) {
    requireThat(data?.format === sync.SYNC_FORMAT && object(data.snapshot) && object(data.web_records || {}));
    const checkKeys = (value, allowed) => requireThat(!value || Object.keys(value).every(k => allowed.includes(k)),
      "档案含当前客户端不认识的字段，请先升级，云端未改动。");
    checkKeys(data, ["format", "lan_format", "snapshot", "web_records", "client", "user", "updated_at", "version", "vocab_study"]);
    checkKeys(data.snapshot, ["format", "vocabulary", "vocab_study", "study"]);
    checkKeys(data.snapshot.vocab_study || data.vocab_study, ["settings", "book_progress", "daily_stats", "cleared"]);
    checkKeys(data.web_records, Object.keys(keys).filter(field => field !== "vocabulary"));
    if ("version" in data) {
      requireThat(typeof data.version === "string" && /^\d+\.\d+\.\d+$/.test(data.version), "档案版本无效。");
      const parts = String(data.version).split(".").map(Number);
      const local = sync.VERSION.split(".").map(Number);
      const i = parts.findIndex((x, n) => x !== local[n]);
      requireThat(parts.length === 3 && parts.every(Number.isSafeInteger) && (i < 0 || parts[i] < local[i]), "请升级后再同步此档案。");
    }
    return sync.parseBackup(codec.serializeForCloud(data));
  }

  function stable(value) {
    if (Array.isArray(value)) return value.map(stable);
    return object(value) ? Object.fromEntries(Object.keys(value).sort().map(k => [k, stable(value[k])])) : value;
  }
  const stamp = value => JSON.stringify(stable(value));
  function rows(doc, field) {
    return field === "vocabulary" ? doc?.snapshot.vocabulary || [] : Object.values(doc?.web_records?.[field] || {});
  }
  function comparable(field, row) {
    if (field === "vocabulary") return { stage: 0, due: 0, reviewed_at: 0, wrong_count: 0, updated_at: 0,
      meaning: "", contexts: [], letter_mistakes: {}, tags: [], ...row };
    if (field === "mistakeTags") return { deleted: false, note: "", ...row };
    return row;
  }
  function business(doc) {
    if (!doc) return "";
    const groups = {};
    for (const field of Object.keys(keys)) {
      groups[field] = rows(doc, field).map(r => stamp(comparable(field, r))).sort();
    }
    for (const field of root.VerbaSyncMerge.NATIVE_TABLES) {
      groups["study." + field] = (doc.snapshot.study?.[field] || []).map(r => {
        const item = { ...r };
        if (field === "sessions") { delete item.id; delete item.paper_id; }
        if (field === "wrong_book") delete item.session_id;
        return stamp(item);
      }).sort();
    }
    const progress = doc.snapshot.vocab_study || doc.vocab_study || {};
    groups.progress = Object.fromEntries(Object.entries(progress).filter(([, v]) => Object.keys(v).length));
    return stamp(groups);
  }

  function index(doc, field) {
    return new Map(rows(doc, field).map(r => [keys[field](r), r]));
  }
  function changes(left, right, merged) {
    const totals = { local: 0, remote: 0, result: 0, added: 0, updated: 0, deleted: 0, remoteDeleted: 0, conflicts: 0 };
    for (const field of Object.keys(keys)) {
      const a = index(left, field), b = index(right, field), m = index(merged, field);
      const live = r => r && !r.deleted;
      totals.local += [...a.values()].filter(live).length;
      totals.remote += [...b.values()].filter(live).length;
      totals.result += [...m.values()].filter(live).length;
      const equal = (x, y) => stamp(comparable(field, x)) === stamp(comparable(field, y));
      for (const [k, row] of m) {
        const prev = a.get(k);
        if (live(row) && !live(prev)) totals.added++;
        if (live(row) && live(prev) && !equal(row, prev)) totals.updated++;
        if (row.deleted && live(prev)) totals.deleted++;
        if (row.deleted && live(b.get(k))) totals.remoteDeleted++;
        if (prev && b.has(k) && !equal(prev, b.get(k))) totals.conflicts++;
      }
    }
    return totals;
  }

  // Recover one item as a new edit. A plain merge cannot beat a later tombstone.
  function recoverable(past, current) {
    const options = [];
    for (const field of Object.keys(keys)) {
      if (field === "attempts") continue;
      const now = index(current, field);
      for (const [key, row] of index(past, field)) {
        if (row.deleted) continue;
        const prev = now.get(key);
        const content = ({ updated_at, ...rest }) => stamp(comparable(field, rest));
        if (!prev || content(prev) !== content(row)) options.push({ field, row, key });
      }
    }
    return options;
  }

  function recover(current, option) {
    const { field, row, key } = option;
    const old = index(current, field).get(key);
    const ms = field === "mistakeTags";
    const at = Math.max(Math.floor(Date.now() / (ms ? 1 : 1000)), (old?.updated_at || 0) + 1, (row.updated_at || 0) + 1);
    requireThat(at <= (ms ? Number.MAX_SAFE_INTEGER : 4102444800), "记录时间异常，无法安全恢复。");
    const fresh = { ...row, updated_at: at };
    // Older live notes/bookmarks omit deleted. The merge otherwise inherits the tombstone.
    if (old?.deleted) fresh.deleted = false;
    const patch = sync.buildPayload({ ...current.snapshot, study: null, vocab_study: {},
      vocabulary: field === "vocabulary" ? [fresh] : [] },
    field === "vocabulary" ? {} : { [field]: field === "mistakeTags" ? { [key]: fresh } : [fresh] });
    return merged(current, patch);
  }

  function merged(local, remote) {
    const result = sync.mergeState(local.snapshot, local.web_records, remote);
    return sync.buildPayload(result.snapshot, result.web_records);
  }

  async function synchronize(api, secret, io, { automatic = false, version, repeat } = {}) {
    requireThat(secret && secret.trim(), "请输入同步口令，口令仅用于本地加解密。");
    requireThat(!automatic || version === undefined, "请手动选择要恢复的记录。");
    const ensure = () => {
      requireThat(io.current(), "同步目标已变更，本次结果已丢弃。");
      if (automatic && !io.ready()) throw new CloudError("editing");
    };
    ensure();
    let past = version ? (await api.pull(secret, version)).payload : null;
    for (let tries = 0; tries <= 2; tries++) {
      ensure();
      const local = validate(io.read());
      const first = business(local);
      const remote = await api.pull(secret);
      ensure();
      const managed = api.mode === "account";
      if (!remote.payload) requireThat(!past && (managed || (!automatic && repeat === secret)), "空档案首次上传前，请重复输入一致的同步口令。");
      let result = merged(local, remote.payload);
      if (past) {
        const selected = await io.choose(recoverable(past, result));
        if (!selected) return null;
        ensure();
        result = recover(result, selected);
      }
      const summary = changes(local, remote.payload, result);
      const unchanged = () => io.current() && business(io.read()) === first;
      if (automatic && !managed && api.mode !== "passphrase") {
        requireThat(summary.local && !summary.deleted && !summary.remoteDeleted, "本机为空或存在删除，请手动预览。");
      } else if (!automatic) {
        if (!await io.confirm(summary, result, remote.payload, tries)) return null;
        ensure();
        if (!unchanged() || (await api.pull(secret)).tag !== remote.tag) continue;
      }
      if (!unchanged()) continue;
      const next = business(result);
      const send = next !== business(remote.payload);
      const prepared = send ? await api.prepare(result, secret, remote.tag) : null;
      ensure();
      if (!unchanged()) continue;
      if (past) {
        const backup = await sync.serializeBackupAsync(local, secret);
        ensure();
        if (!unchanged()) continue;
        if (await io.backup(backup) === false) return null;
        ensure();
        if (!unchanged()) continue;
      }
      if (next !== first) io.commit(result);
      past = null;
      ensure();
      const stillCurrent = () => io.current() && business(io.read()) === next;
      if (!stillCurrent()) continue;
      try {
        const tag = send ? await api.push(prepared, () => { ensure(); return stillCurrent(); }) : remote.tag;
        requireThat(io.current(), "同步目标已变更，本次结果已丢弃。");
        api.acknowledge();
        return { tag, sent: send, clean: (!automatic || io.ready()) && stillCurrent() };
      } catch (error) {
        if (error.code !== 412 || tries === 2) throw error;
      }
    }
    throw new Error("本机或云端持续变化，请稍后重新预览。");
  }
  root.VerbaCloud = { connect, synchronize, endpoint, defaultService, temporaryLogin,
    business, changes, recoverable, recover, merged, validate, CloudError };
})(window);
