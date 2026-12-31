"use strict";
const byId = id => document.getElementById(id);
const login = byId("login"), dashboard = byId("dashboard"), modal = byId("modal");
let page = 1, generation = 0, request = 0, timer, debounce, expiry, revokeId, inviteTimer;
let passwordEnabled = false, ticket = "", setupTimer;
const security = byId("security");

function loginStep(challenge = "") {
  ticket = challenge;
  login.reset();
  byId("password").type = "password";
  byId("passwordStep").hidden = !passwordEnabled || !!ticket;
  byId("pinStep").hidden = !ticket;
  byId("loginTitle").textContent = ticket ? "两步验证" : "管理员登录";
  byId("loginHint").textContent = ticket ? "打开 Google Authenticator，输入素笺研习的动态码。" : "管理素笺研习的账号与注册邀请";
  byId("signIn").classList.toggle("primary", !passwordEnabled);
  byId("loginMessage").textContent = "";
  if (ticket) byId("pin").focus();
}

function lock(message = "", leaving = false) {
  generation++;
  clearTimeout(timer);
  clearTimeout(inviteTimer);
  clearTimeout(debounce);
  expiry = 0;
  security.close();
  mailPanel.clear();
  loginStep();
  modal.close();
  byId("code").value = byId("query").value = byId("setup").value = "";
  byId("users").replaceChildren();
  byId("invites").replaceChildren();
  byId("inviteSearch").value = byId("inviteNote").value = "";
  byId("inviteMatch").textContent = "";
  for (const id of ["total", "pending", "bytes", "database", "summary", "message"]) byId(id).replaceChildren();
  dashboard.hidden = byId("tools").hidden = byId("loading").hidden = true;
  login.hidden = false;
  page = 1;
  byId("loginMessage").textContent = message;
  if (leaving) return;
  api("methods").then(data => {
    if (!login.hidden && !ticket && passwordEnabled !== data.password) {
      passwordEnabled = data.password;
      loginStep();
      byId("loginMessage").textContent = message;
    }
  }).catch(() => {});
}

async function api(path, data = {}) {
  const current = generation;
  const response = await fetch("/api/" + path, {
    method: "POST", headers: {"Content-Type":"application/json"},
    body: JSON.stringify(data), cache:"no-store", redirect:"error", signal:AbortSignal.timeout(15000)
  });
  const result = await response.json();
  if (current !== generation) throw new Error("会话已结束");
  if (response.ok) return result;
  if (response.status === 401 && result.error === "login_required") {
    lock(dashboard.hidden ? "" : "登录已过期，请重新登录。");
  }
  const messages = {
    invalid_login: "管理员密码不正确。",
    invalid_pin: "动态码无效或已经使用，请输入最新的 6 位数字。",
    admin_password: "请使用 12–128 个字符的管理员密码。",
    already_enabled: "已完成设置，请刷新页面。",
    invalid_setup: "设置码无效或已过期，请重新获取。",
    invalid_passkey: "未能验证通行密钥，请重试。",
    expired_challenge: "验证已过期，请重新登录。",
    already_bound: "管理台已绑定设备，请用已有通行密钥登录。",
    slow_down: "操作过于频繁，请在一分钟后重试。",
    invite_unavailable: "这条邀请已使用、过期或被撤销。",
    notes_unavailable: "请先更新同步服务，再生成带备注的邀请码。",
    mail_changed: "其他窗口已调整发信设置，请取消并刷新后重试。",
    mail_limits: "请填写有效的正整数，31 天上限不能低于 24 小时上限。",
    mail_last: "请先启用其他可用渠道，避免注册验证码停发。",
    mail_not_ready: "请先接入这个发信服务。",
    email_format: "请填写一个有效的收件邮箱。",
    mail_test_config: "服务端尚未配置这个渠道，请配置后刷新。",
    mail_test_offline: "暂时无法联系发信进程，请检查同步服务是否已启动。",
    mail_test_limit: "该渠道近 24 小时的测试次数已用完。",
    mail_limits_used: "该渠道的本站发信额度已用完。",
    mail_test_reserved: "剩余的最后一次额度已为注册验证码保留。",
    mail_test_limited: "该服务商已限流。请稍后再试，本次没有切换服务商。",
    mail_test_blocked: "该服务商账号正处于平台审核、试用限制或临时风控状态（如待工单解封，或审核期仅允许发往同域邮箱）。请先在服务商后台完成审核或解封。",
    mail_test_sender: "发件邮箱或发件域名尚未在该服务商完成激活验证（请检查域名所有权 TXT/DKIM 记录或确认邮件）。",
    mail_test_auth: "密钥校验未通过。请核对 API Key / Secret Key / Token 是否正确且具有发信权限。",
    mail_test_rejected: "服务商拒绝了本次发送。请检查发件人、收件地址及平台发信限制。",
    mail_test_unknown: "暂时无法确认服务商是否受理。请先查看收件箱，避免重复发送。",
    mail_protected: "无法安全更新该渠道的配置，原有密钥未更改。",
    mail_key_format: "请粘贴完整密钥，不要包含空格、换行或 Bearer 前缀。",
    mail_save_failed: "未能确认保存结果，请刷新后查看接入状态。",
    mail_client_name: "请输入 1–40 个可见字符的应用名称。",
    mail_client_exists: "已存在同名接入应用，请换一个名称。",
    mail_client_missing: "该接入应用不存在或已被撤销，请刷新。",
    mail_client_limit_count: "接入应用数量已达上限。",
    secure_required: "接入服务需要使用 HTTPS 管理台。",
    storage_unavailable: "暂时无法读取数据库，请稍后重试。"
  };
  if (result.error === "setup_required" || result.error === "already_bound") {
    const enroll = result.error === "setup_required";
    byId("enroll").hidden = !enroll;
    byId("signIn").textContent = enroll ? "绑定通行密钥" : "使用通行密钥登录";
    byId("setup").value = "";
    if (enroll) throw new Error("请先输入一次性设置码，绑定管理员设备。");
  }
  if (result.error === "expired_challenge" && ticket) loginStep();
  throw new Error(messages[result.error] || "请求失败，请刷新页面后重试。");
}

function explain(error) {
  return error instanceof TypeError || error.name === "TimeoutError" || error.name === "AbortError" || error instanceof SyntaxError
    ? "连接中断，操作结果未知，请刷新核对。" : error.message;
}

function size(value) {
  let i = 0;
  while (value >= 1024 && i < 4) { value /= 1024; i++; }
  return [Number(value.toFixed(2)).toLocaleString("zh-CN"), ["B","KiB","MiB","GiB","TiB"][i]];
}
function date(ts) {
  return new Date(ts * 1000).toLocaleString("sv-SE", {hour12:false}).slice(0,16);
}
function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}
function render(data) {
  passwordEnabled = data.passwordEnabled;
  byId("configure").hidden = passwordEnabled;
  page = data.page;
  clearTimeout(timer);
  expiry = Date.now() + (data.sessionExpires - data.now) * 1000;
  timer = setTimeout(() => lock("登录已过期，请重新登录。"), Math.max(0, expiry - Date.now()));
  byId("updated").textContent = "更新于 " + date(data.now).slice(11);
  byId("total").textContent = data.total;
  byId("pending").textContent = data.invites.length;
  clearTimeout(inviteTimer);
  if (data.invites.length) {
    const seconds = data.invites.at(-1).expires - data.now;
    inviteTimer = setTimeout(() => refresh(), Math.min(seconds, 86400) * 1000);
  }
  for (const field of ["bytes","database"]) {
    const [value, unit] = size(data[field]);
    byId(field).replaceChildren(value, element("small", unit));
  }
  byId("summary").textContent = data.match !== data.total ? "匹配 " + data.match + " 个账号"
    : "全库共 " + data.archives + " 份档案，保留 " + data.versions + " 个版本";
  byId("users").replaceChildren(...data.users.map(user => {
    const row = document.createElement("tr");
    row.append(...[user.username, user.updated ? date(user.updated) : "尚未上传", user.versions,
      size(user.bytes).join(" ")].map(v => element("td", v)));
    return row;
  }));
  byId("pager").hidden = data.match <= 20;
  byId("prev").disabled = page <= 1;
  byId("next").disabled = page * 20 >= data.match;
  byId("page").textContent = page + " / " + Math.ceil(data.match / 20);
  byId("empty").hidden = data.users.length > 0;
  byId("empty").textContent = data.total ? "没有匹配的账号" : "暂无注册账号";
  byId("invites").replaceChildren(...data.invites.map(invite => {
    const li = document.createElement("li"), desc = document.createElement("div");
    const revoke = element("button", "撤销");
    revoke.setAttribute("aria-label", "撤销邀请 " + invite.id);
    revoke.onclick = () => showInvite(invite);
    if (invite.note) desc.append(element("strong", invite.note));
    desc.append(element("code", invite.id), element("small", date(invite.expires) + " 到期"));
    li.append(desc, revoke);
    return li;
  }));
  byId("noInvites").hidden = data.invites.length > 0;
  byId("inviteFilter").hidden = !data.invites.length;
  if (!data.invites.length) byId("inviteSearch").value = "";
  filterInvites();
  login.hidden = byId("loading").hidden = true;
  dashboard.hidden = byId("tools").hidden = false;
}

async function refresh(notice = "") {
  const id = ++request, current = generation;
  try {
    const result = await api("overview", {query:byId("query").value, page});
    if (id !== request || current !== generation) return;
    render(result);
    byId("message").textContent = notice;
  } catch (e) {
    if (id !== request || current !== generation) return;
    if (dashboard.hidden) lock(explain(e));
    else byId("message").textContent = explain(e);
  }
}

byId("signIn").onclick = async () => {
  const button = byId("signIn");
  button.disabled = true;
  try {
    if (!window.PublicKeyCredential?.parseCreationOptionsFromJSON || !PublicKeyCredential.parseRequestOptionsFromJSON) {
      throw Error("请在新版 Edge 或 Chrome 中通过 HTTPS 打开管理台。");
    }
    byId("loginMessage").textContent = "";
    const challenge = await api("begin", {setup:byId("setup").value.trim()});
    byId("setup").value = "";
    const key = challenge.register
      ? await navigator.credentials.create({publicKey:PublicKeyCredential.parseCreationOptionsFromJSON(challenge.options)})
      : await navigator.credentials.get({publicKey:PublicKeyCredential.parseRequestOptionsFromJSON(challenge.options)});
    await api("login", {ticket:challenge.ticket, credential:key.toJSON()});
    loginStep();
    byId("enroll").hidden = true;
    byId("signIn").textContent = "使用通行密钥登录";
    await refresh();
  } catch (e) {
    byId("loginMessage").textContent = e.name === "NotAllowedError" ? "已取消或超时，请重新确认。" : explain(e);
  } finally { button.disabled = false; }
};
byId("back").onclick = () => { loginStep(); byId("password").focus(); };
byId("reveal").onchange = e => { byId("password").type = e.target.checked ? "text" : "password"; };
login.onsubmit = async e => {
  e.preventDefault();
  if (!passwordEnabled) return byId("signIn").click();
  const buttons = login.querySelectorAll("button");
  buttons.forEach(b => b.disabled = true);
  byId("loginMessage").textContent = "";
  try {
    if (!ticket) {
      const password = byId("password").value;
      byId("password").value = "";
      if (!password) throw Error("请填写管理员密码。");
      loginStep((await api("password", {password})).ticket);
    } else {
      const pin = byId("pin").value.trim();
      byId("pin").value = "";
      if (!/^\d{6}$/.test(pin)) throw Error("请输入 6 位动态码。");
      await api("totp", {ticket, pin});
      loginStep();
      await refresh();
    }
  } catch (error) { byId("loginMessage").textContent = explain(error); }
  finally { buttons.forEach(b => b.disabled = false); }
};
byId("configure").onclick = () => security.showModal();
byId("cancelSetup").onclick = () => security.close();
security.onclose = () => {
  clearTimeout(setupTimer);
  byId("enable").reset();
  byId("manual").textContent = byId("setupError").textContent = "";
  byId("qr").removeAttribute("src");
  byId("choosePassword").hidden = false;
  byId("pairOtp").hidden = true;
  byId("enableButton").textContent = "验证身份";
};
byId("enable").onsubmit = async e => {
  e.preventDefault();
  const button = byId("enableButton");
  if (button.disabled) return;
  button.disabled = true;
  byId("setupError").textContent = "";
  try {
    if (byId("pairOtp").hidden) {
      const password = byId("newPassword").value;
      if (!password.trim() || [...password].length < 12) throw Error("管理员密码至少 12 个字符。");
      if (password !== byId("repeatPassword").value) throw Error("两次密码不一致。");
      const challenge = await api("begin");
      const key = await navigator.credentials.get({publicKey:PublicKeyCredential.parseRequestOptionsFromJSON(challenge.options)});
      if (!security.open) return;
      const result = await api("setup-password", {password, ticket:challenge.ticket, credential:key.toJSON()});
      if (!security.open) return;
      byId("enable").reset();
      byId("qr").src = "data:image/svg+xml;base64," + result.qr;
      byId("manual").textContent = result.secret;
      byId("choosePassword").hidden = true;
      byId("pairOtp").hidden = false;
      button.textContent = "确认启用";
      byId("bindPin").focus();
      setupTimer = setTimeout(() => security.close(), 300000);
    } else {
      const pin = byId("bindPin").value.trim();
      byId("bindPin").value = "";
      await api("confirm-password", {pin});
      security.close();
      await refresh("两步登录已启用。下次登录请使用新的动态码，或直接使用通行密钥。");
    }
  } catch (error) {
    if (security.open) byId("setupError").textContent = error.name === "NotAllowedError" ? "已取消设备验证。" : explain(error);
  } finally { button.disabled = false; }
};
byId("logout").onclick = async () => {
  lock("正在退出…");
  try { await api("logout"); lock(); }
  catch { lock("未能确认退出，请恢复网络后重新打开并退出。"); }
};
byId("refresh").onclick = () => byId("mailArea").hidden ? refresh() : mailPanel.load();
byId("prev").onclick = () => { page = Math.max(1, page - 1); refresh(); };
byId("next").onclick = () => { page++; refresh(); };
byId("query").oninput = () => {
  clearTimeout(debounce);
  debounce = setTimeout(() => { page = 1; refresh(); }, 250);
};
byId("searchForm").onsubmit = e => {
  e.preventDefault(); clearTimeout(debounce); page = 1; refresh();
};

function filterInvites() {
  const query = byId("inviteSearch").value.trim().toLowerCase();
  let count = 0;
  for (const item of byId("invites").children) {
    item.hidden = !item.firstChild.textContent.toLowerCase().includes(query);
    if (!item.hidden) count++;
  }
  byId("inviteMatch").textContent = query ? "匹配 " + count + " 个待使用邀请码" : "";
}
byId("inviteSearch").oninput = filterInvites;
function updateInviteOptions() {
  byId("inviteTime").hidden = byId("lifetime").value !== "custom";
  byId("duration").max = String(30 * 86400 / Number(byId("durationUnit").value));
  byId("customCount").hidden = byId("count").value !== "custom";
  byId("feedback").textContent = "";
}
for (const id of ["lifetime", "durationUnit", "count"]) byId(id).onchange = updateInviteOptions;
function showInvite(invite) {
  const issuing = !invite;
  revokeId = invite?.id;
  byId("modalTitle").textContent = issuing ? "生成邀请码" : "撤销这条邀请？";
  byId("detail").textContent = issuing ? "每个码只能注册一个账号。"
    : (invite.note ? "「" + invite.note + "」" : "") + "编号 " + invite.id + " 的邀请码将立即失效，无法恢复。";
  if (issuing) {
    byId("count").value = "1";
    byId("lifetime").value = byId("durationUnit").value = "3600";
    byId("duration").value = "2";
    byId("customCount").value = "";
    updateInviteOptions();
  }
  byId("options").hidden = !issuing;
  byId("issued").hidden = true;
  byId("code").value = "";
  byId("feedback").textContent = "";
  byId("confirm").textContent = issuing ? "确认生成" : "确认撤销";
  byId("confirm").className = issuing ? "primary" : "danger";
  byId("dismiss").textContent = "取消";
  modal.showModal();
}
byId("create").onclick = () => showInvite();
byId("dismiss").onclick = () => modal.close();
modal.onclose = () => {
  byId("code").value = byId("inviteNote").value = byId("detail").textContent = "";
  revokeId = null;
};
modal.oncancel = e => { if (byId("confirm").disabled) e.preventDefault(); };
byId("confirm").onclick = async () => {
  if (!byId("options").hidden) {
    const count = Number(byId(byId("customCount").hidden ? "count" : "customCount").value);
    const lifetime = byId("inviteTime").hidden ? Number(byId("lifetime").value)
      : Number(byId("duration").value) * Number(byId("durationUnit").value);
    if (!byId("inviteTime").hidden && !byId("duration").validity.valid) {
      byId("feedback").textContent = "有效期请填整数，最短 1 分钟，最长 30 天。";
      return byId("duration").focus();
    }
    if (!Number.isInteger(count) || count < 1 || count > 100) {
      byId("feedback").textContent = "生成数量请填 1–100 之间的整数。";
      return byId("customCount").focus();
    }
    const note = byId("inviteNote").value.trim();
    byId("confirm").disabled = byId("dismiss").disabled = true;
    try {
      const {items} = await api("invites", {count, lifetime, note});
      byId("inviteSearch").value = "";
      byId("modalTitle").textContent = "已生成 " + items.length + " 个邀请码";
      byId("detail").textContent = (note ? note + " · " : "") + date(items[0].expires) + " 到期。完整码仅显示本次，请复制保存。";
      byId("options").hidden = true;
      byId("issued").hidden = false;
      byId("code").rows = Math.min(12, items.length * 3);
      byId("code").value = items.map(i => i.code).join("\n");
      byId("feedback").textContent = "";
      byId("dismiss").textContent = "关闭";
      byId("confirm").textContent = items.length > 1 ? "全部复制" : "复制邀请码";
      await refresh();
    } catch (e) { byId("feedback").textContent = explain(e); }
    finally { byId("confirm").disabled = byId("dismiss").disabled = false; }
    return;
  }
  if (!revokeId) {
    try {
      await navigator.clipboard.writeText(byId("code").value);
      byId("confirm").textContent = "已复制";
    } catch {
      byId("code").select();
      byId("feedback").textContent = "请手动复制选中的邀请码。";
    }
    return;
  }
  byId("confirm").disabled = byId("dismiss").disabled = true;
  let notice = "";
  try { await api("invites/revoke", {id:revokeId}); }
  catch (e) { notice = explain(e); }
  finally {
    byId("confirm").disabled = byId("dismiss").disabled = false;
    modal.close();
    if (!dashboard.hidden) await refresh(notice);
  }
};
const mailPanel = (() => {
  const area = byId("mailArea"), dialog = byId("mailDialog"), notice = byId("mailNotice");
  const enabled = byId("mailEnable"), position = byId("mailPosition");
  const day = byId("mailDay"), month = byId("mailMonth"), save = byId("mailSave");
  const resetLimits = byId("mailReset");
  const test = byId("testDialog"), address = byId("testAddress"), send = byId("testSubmit");
  const result = byId("testResult"), closeTest = byId("testClose");
  const connection = byId("connectionDialog"), connectForm = byId("connectionForm");
  const connectSave = byId("connectionSave");
  const from = byId("connectionFrom"), key = byId("connectionKey"), secret = byId("connectionSecret");
  const pairDialog = byId("clientPairDialog"), createForm = byId("clientCreateForm");
  const editClientDialog = byId("clientEditDialog"), editClientForm = byId("clientEditForm");
  const confirmDialog = byId("clientConfirmDialog");
  const keyNames = {resend:"API Key", postmark:"Server API Token", sender:"API Key", mailtrap:"API Token",
    mailjet:"API Key", elastic:"API Key"};
  const defaultSenders = {resend:"verify@mail.red2blue.xyz", sender:"noreply@red2blue.xyz", mailtrap:"verify@notify.red2blue.xyz",
    mailjet:"verify@notify.red2blue.xyz"};
  let connecting = null;
  let testing = null;
  let pairingBundle = null, snippetMode = "json", editingClient = null, pendingConfirm = null;
  const values = ["mailFirst", "mailReady", "mailAccepted", "mailFailed"];
  let model, editing, revision, fetchId = 0;
  const threshold = byId("warningThreshold"), warningKey = "verba.admin.mail.warning";
  const history = byId("activityDialog"), filters = history.querySelectorAll("select");
  let activityRequest = 0, activityPage = 1, warning = 80;
  try {
    const saved = Number(localStorage.getItem(warningKey));
    if (Number.isInteger(saved) && saved >= 1 && saved <= 100) warning = saved;
  } catch {}
  threshold.value = String(warning);
  threshold.oninput = () => {
    if (!threshold.validity.valid) {
      byId("warningHint").textContent = "请填 1–100 的整数，当前仍为 " + warning + "%";
      return;
    }
    warning = threshold.valueAsNumber;
    try {
      localStorage.setItem(warningKey, String(warning));
      byId("warningHint").textContent = "已保存到此浏览器";
    } catch { byId("warningHint").textContent = "仅本次生效"; }
    renderWarnings();
  };

  function renderWarnings() {
    const box = byId("quotaWarnings");
    box.replaceChildren();
    function check(item, isApp) {
      const warnings = [];
      for (const [period, used, max] of [["24 小时", item.usedDay, item.daily], ["31 天", item.usedMonth, item.monthly]]) {
        if (max && used * 100 >= max * warning)
          warnings.push(period + (used >= max ? " 已达上限" : " 剩余 " + (max - used)) + "（" + used + "/" + max + "）");
      }
      if (!warnings.length) return;
      const line = element("div", ""), manage = element("button", "调整额度");
      line.className = "row";
      manage.setAttribute("aria-label", "调整 " + item.name + " 的额度");
      manage.onclick = () => isApp ? openEditClient(item) : edit(item);
      line.append(element("span", (isApp ? "应用 " : "") + item.name + " · " + warnings.join("，")), manage);
      box.append(line);
    }
    for (const item of model?.channels || []) if (item.active) check(item, false);
    for (const item of model?.clients || []) if (item.enabled) check(item, true);
    box.hidden = !box.childElementCount;
  }

  function activityRow(item) {
    const result = {accepted:"已受理", failed:"失败", limited:"限流", pending:"待确定", unknown:"结果未知"};
    const source = {code:"注册验证码", test:"测试邮件", legacy:"旧版应用", app:item.application || "已撤销应用"};
    const channel = model.channels.find(p => p.id === item.provider);
    const li = element("li", ""), state = element("strong", result[item.outcome] || "结果未知");
    if (["failed", "limited"].includes(item.outcome)) state.className = "problem";
    const when = new Date(item.ts * 1000).toLocaleString("sv-SE", {hour12:false});
    li.append(element("time", when), element("span", channel?.name || "未知渠道"),
              element("span", source[item.source]), state);
    return li;
  }
  async function readActivity(page = 1) {
    const id = ++activityRequest, status = byId("activityStatus"), rows = byId("activityRows");
    status.textContent = "正在读取…";
    rows.replaceChildren();
    byId("activityPager").hidden = true;
    try {
      const data = await api("mail/activity", {days:Number(byId("activityDays").value),
        provider:byId("activityProvider").value, source:byId("activitySource").value,
        outcome:byId("activityOutcome").value, page});
      if (id !== activityRequest || !history.open) return;
      const pages = Math.ceil(data.total / data.pageSize);
      activityPage = data.page;
      rows.replaceChildren(...data.items.map(activityRow));
      rows.scrollTop = 0;
      status.textContent = data.total ? "共 " + data.total + " 次尝试" : "没有匹配的记录";
      byId("activityPage").textContent = data.page + " / " + pages;
      byId("activityPager").hidden = pages < 2;
      byId("activityPrev").disabled = data.page <= 1;
      byId("activityNext").disabled = data.page >= pages;
    } catch (e) {
      if (id === activityRequest && history.open) status.textContent = explain(e);
    }
  }
  function openActivity(outcome = "") {
    if (!model) return;
    byId("activityProvider").replaceChildren(new Option("全部渠道", ""),
      ...model.channels.map(p => new Option(p.name, p.id)));
    byId("activitySource").replaceChildren(new Option("全部来源", ""), new Option("注册验证码", "code"),
      new Option("测试邮件", "test"), new Option("所有外部应用", "apps"),
      ...model.clients.map(c => new Option(c.name, "app:" + c.id)), new Option("旧版应用", "legacy"));
    byId("activityDays").value = "1";
    byId("activityOutcome").value = outcome;
    history.showModal();
    readActivity();
  }
  function clearActivity() {
    ++activityRequest;
    for (const id of ["activityRows", "activitySource", "activityProvider", "activityStatus"]) byId(id).replaceChildren();
  }
  byId("viewActivity").onclick = () => openActivity();
  byId("mailAccepted").onclick = () => openActivity("accepted");
  byId("mailFailed").onclick = () => openActivity("problems");
  for (const filter of filters) filter.onchange = () => readActivity();
  byId("activityPrev").onclick = () => readActivity(activityPage - 1);
  byId("activityNext").onclick = () => readActivity(activityPage + 1);
  byId("activityRefresh").onclick = () => readActivity();
  byId("activityClose").onclick = () => history.close();
  history.onclose = () => { if (!history.open) clearActivity(); };

  function show(active) {
    area.hidden = !active;
    byId("accountArea").hidden = active;
    byId("mailTab").setAttribute("aria-pressed", String(active));
    byId("accountTab").setAttribute("aria-pressed", String(!active));
  }
  function clear() {
    ++fetchId;
    model = editing = revision = null;
    dialog.close();
    history.close();
    clearActivity();
    byId("quotaWarnings").replaceChildren();
    resetTest();
    resetConnection();
    closePairDialog();
    closeEditClient();
    closeConfirmDialog();
    show(false);
    byId("mailData").hidden = true;
    for (const id of [...values, "mailAcceptedSplit", "mailRows", "clientRows", "clientFooter", "clientEndpointHint",
                      "mailNotice", "mailHint", "mailTitle", "mailCap", "mailUpdated", "mailError", "mailWhy",
                      "mailLimitError", "mailDayUsage", "mailMonthUsage"]) byId(id).replaceChildren();
    byId("mailForm").reset();
  }
  function meter(channel, label, value, max, codeValue, cloudValue, input) {
    const button = element("button", "");
    button.type = "button";
    button.className = "mail-usage edit-limit";
    button.setAttribute("aria-haspopup", "dialog");
    button.setAttribute("aria-label", "修改 " + channel.name + " " + label + "上限，已用 " + value + " 次，上限 " + max + " 次");
    button.title = "修改" + label + "上限";
    button.onclick = () => edit(channel, input);
    const numbers = element("span", value + " / ");
    numbers.append(element("strong", max));
    const bar = document.createElement("progress");
    bar.max = max;
    bar.value = Math.min(value, max);
    bar.setAttribute("aria-hidden", "true");
    const split = element("span", "验证码 " + (codeValue || 0) + " · 应用 " + (cloudValue || 0));
    split.className = "usage-split";
    button.append(element("small", label), numbers, bar, split);
    return button;
  }
  function row(channel, first) {
    const item = document.createElement("li");
    item.className = "mail-grid";
    item.dataset.provider = channel.id;
    const name = element("div", "");
    name.className = "mail-name";
    const identity = element("div", "");
    identity.append(element("strong", channel.name), element("small", channel.sender ||
      (channel.configured ? "已配置发信服务" : "待接入")));
    name.append(element("span", String(channel.position).padStart(2, "0")), identity);
    const state = element("div", "");
    const label = !channel.configured ? "未接入" : !channel.active ? "未启用" :
      channel.available ? (channel === first ? "首选" : "备用") :
      channel.usedDay >= channel.daily || channel.usedMonth >= channel.monthly ? "额度已用完" : "限流中";
    const route = element("strong", label);
    route.className = channel.available ? "available" : channel.active ? "limited" : "idle";
    state.append(route);
    const lastProblem = Math.max(channel.lastError, channel.lastLimited);
    if (lastProblem && lastProblem >= channel.lastAccepted) {
      state.append(element("small", (channel.lastLimited >= channel.lastError ? "限流 " : "发送失败 ") + date(lastProblem)));
    } else if (channel.lastAccepted) state.append(element("small", "受理 " + date(channel.lastAccepted)));
    const change = element("button", "管理");
    change.setAttribute("aria-label", "管理 " + channel.name);
    change.onclick = () => edit(channel);
    const buttons = element("div", "");
    buttons.className = "mail-buttons";
    const connect = element("button", "接入");
    connect.className = "connect-mail";
    connect.setAttribute("aria-label", "接入 " + channel.name);
    connect.setAttribute("aria-haspopup", "dialog");
    connect.onclick = () => openConnection(channel);
    buttons.append(connect);
    change.className = "manage-mail";
    const probe = element("button", "测试发送");
    probe.setAttribute("aria-label", "测试发送 · " + channel.name);
    probe.setAttribute("aria-haspopup", "dialog");
    probe.onclick = () => openTest(channel);
    buttons.append(change, probe);
    state.className = "mail-state";
    item.append(name, state,
      meter(channel, "近 24 小时", channel.usedDay, channel.daily, channel.codeDay, channel.cloudMailDay, day),
      meter(channel, "近 31 天", channel.usedMonth, channel.monthly, channel.codeMonth, channel.cloudMailMonth, month),
      buttons);
    return item;
  }
  function clientMeter(label, used, limit) {
    const box = element("div", "");
    box.className = "client-usage";
    const span = element("span", used + " / ");
    span.append(element("strong", limit > 0 ? String(limit) : "不限"));
    box.append(element("small", label), span);
    return box;
  }
  function clientRow(client) {
    const item = document.createElement("li");
    item.className = "client-grid";
    item.dataset.client = client.id;
    const identity = element("div", "");
    identity.append(element("strong", client.name), element("small", "密钥 " + client.keyPrefix + "…"));
    const state = element("div", "");
    state.className = "mail-state";
    const status = element("strong", client.enabled ? "已启用" : "已停用");
    status.className = client.enabled ? "available" : "idle";
    state.append(status);
    if (client.lastUsed) {
      state.append(element("small", (client.lastProvider ? client.lastProvider + " · " : "") + date(client.lastUsed)));
    } else {
      state.append(element("small", "尚未调用"));
    }
    const buttons = element("div", "");
    buttons.className = "mail-buttons";
    const manageBtn = element("button", "管理");
    manageBtn.className = "manage-client";
    manageBtn.setAttribute("aria-label", "管理应用 " + client.name);
    manageBtn.onclick = () => openEditClient(client);
    const rotateBtn = element("button", "轮换密钥");
    rotateBtn.className = "rotate-client";
    rotateBtn.setAttribute("aria-label", "轮换密钥 " + client.name);
    rotateBtn.onclick = () => openConfirm("rotate", client);
    const revokeBtn = element("button", "撤销");
    revokeBtn.className = "revoke-client danger-outline";
    revokeBtn.setAttribute("aria-label", "撤销应用 " + client.name);
    revokeBtn.onclick = () => openConfirm("delete", client);
    buttons.append(manageBtn, rotateBtn, revokeBtn);
    item.append(identity, state,
      clientMeter("近 24 小时", client.usedDay, client.daily),
      clientMeter("近 31 天", client.usedMonth, client.monthly),
      buttons);
    return item;
  }
  function renderClients(data) {
    const clients = data.clients || [];
    const endpoint = data.endpoint || "";
    byId("clientEndpointHint").textContent = endpoint
      ? "统一接口 " + endpoint + "（请求头 X-Verba-Mail-Key，自动按上方顺序切换渠道）"
      : "为外部项目签发独立密钥，按上方顺序自动切换发信渠道。";
    byId("noClients").hidden = clients.length > 0;
    byId("clientRows").replaceChildren(...clients.map(clientRow));
    const legacy = data.legacyRelay || {usedDay:0, usedMonth:0};
    byId("clientFooter").textContent = legacy.usedMonth > 0
      ? "服务器默认环境变量密钥：近 24 小时 " + legacy.usedDay + " 次 · 近 31 天 " + legacy.usedMonth +
        " 次（仍可兼容使用，也建议在上方创建独立应用密钥以便单独启停与统计）。"
      : "每个应用拥有独立密钥，数据库只存不可逆摘要。停用、轮换或撤销后立即生效。";
  }
  function renderMail(data) {
    model = data;
    const channels = data.channels, live = channels.filter(p => p.available);
    const sum = prop => channels.reduce((n, p) => n + (p[prop] || 0), 0);
    byId("mailUpdated").textContent = "验证码、接入应用与测试邮件 · 更新于 " + date(data.now).slice(11);
    byId("mailFirst").textContent = live[0]?.name || "暂无";
    byId("mailReady").textContent = live.length + " / " + channels.length;
    byId("mailAccepted").textContent = sum("accepted");
    byId("mailAcceptedSplit").textContent = "验证码 " + sum("codeAccepted") + " · 外部应用 " + sum("cloudMailAccepted");
    byId("mailFailed").textContent = sum("failed");
    renderWarnings();
    byId("mailRows").replaceChildren(...channels.map(p => row(p, live[0])));
    renderClients(data);
    if (testing) showTestUsage(channels.find(p => p.id === testing.channel.id));
    byId("mailData").hidden = false;
    notice.textContent = live.length ? "" : "暂无可用渠道。请检查发信配置和额度。";
  }
  async function load() {
    const id = ++fetchId;
    notice.textContent = "正在读取发信设置…";
    try {
      const data = await api("mail");
      if (id === fetchId) renderMail(data);
    } catch (error) {
      if (id === fetchId) notice.textContent = explain(error);
    }
  }
  function resetConnection() {
    connecting = null;
    connection.close();
    connectForm.reset();
    key.value = secret.value = from.value = "";
    byId("connectionError").textContent = "";
    connectSave.disabled = byId("connectionCancel").disabled = false;
  }
  function openConnection(channel) {
    if (!model || !Object.hasOwn(keyNames, channel.id)) return;
    resetConnection();
    connecting = {id:channel.id, revision:model.revision};
    byId("connectionTitle").textContent = channel.configured ? "更换 " + channel.name + " 密钥" : "接入 " + channel.name;
    byId("connectionHint").textContent = channel.id === "postmark" ?
      "使用发信服务器的 Server API Token。请勿使用账号管理令牌。" :
      "在 " + channel.name + " 复制发信凭据，只授予所需的发信权限。";
    byId("connectionKeyLabel").textContent = keyNames[channel.id];
    from.value = channel.sender || defaultSenders[channel.id] || "";
    byId("connectionExtra").hidden = secret.disabled = channel.id !== "mailjet";
    byId("connectionNote").textContent = channel.active
      ? "此渠道正在发信。保存后下一封邮件将使用新凭据。密钥保存后不可查看。"
      : "密钥保存后不可查看。保存不会发邮件，也不会自动启用注册发信。";
    connectSave.textContent = channel.configured ? "保存并替换" : "保存";
    connection.showModal();
    (from.value ? key : from).focus();
  }
  byId("connectionCancel").onclick = resetConnection;
  connection.oncancel = e => { e.preventDefault(); if (!connectSave.disabled) resetConnection(); };
  connectForm.onsubmit = async event => {
    event.preventDefault();
    const attempt = connecting;
    if (!attempt || connectSave.disabled || !connection.open) return;
    const error = byId("connectionError");
    error.textContent = "";
    if (![key, ...(secret.disabled ? [] : [secret])].every(input => /^[!-~]{8,2048}$/.test(input.value.trim()))) {
      error.textContent = "请粘贴完整密钥，不要包含空格或 Bearer 前缀。";
      return;
    }
    const data = {...attempt, sender:from.value.trim(), key:key.value.trim()};
    if (!secret.disabled) data.secret = secret.value.trim();
    connectSave.disabled = byId("connectionCancel").disabled = true;
    const caption = connectSave.textContent;
    connectSave.textContent = "正在保存…";
    try {
      ++fetchId;
      const updated = await api("mail/connect", data);
      if (attempt !== connecting) return;
      const channel = updated.channels.find(c => c.id === attempt.id);
      resetConnection();
      renderMail(updated);
      notice.textContent = channel.name + (channel.active ? " 已更新，原发信顺序和额度已保留。" : " 已接入。请先测试发送，再到「管理」启用注册发信。");
      byId("mailRows").querySelector('[data-provider="' + channel.id + '"] button:last-child')?.focus();
    } catch (e) {
      if (attempt === connecting) error.textContent = explain(e);
    } finally {
      data.key = data.secret = null;
      if (attempt === connecting) {
        connectSave.disabled = byId("connectionCancel").disabled = false;
        connectSave.textContent = caption;
      }
    }
  };
  function resetTest() {
    const id = testing?.channel.id;
    testing = null;
    test.close();
    byId("testForm").reset();
    for (const key of ["testHint", "testTitle", "testResult", "testQuota"]) byId(key).textContent = "";
    if (id && !area.hidden) byId("mailRows").querySelector('[data-provider="' + id + '"] button:last-child')?.focus();
  }
  function showTestUsage(channel) {
    byId("testQuota").textContent = "近 24 小时已测试 " + channel.testsToday + " / " + model.testsPerDay +
      " 次。每次计入发信额度，同一渠道间隔 60 秒。";
  }
  function openTest(channel) {
    testing = {channel, revision:model.revision, busy:false};
    byId("testTitle").textContent = channel.name + " · 测试发送";
    const reason = channel.configured ? "" : "请先接入 " + channel.name + "，填写发件邮箱和密钥。";
    byId("testHint").textContent = reason ||
      "将由 " + channel.sender + " 直接发送一封测试邮件，请确认该服务已通过审核且有可用的免费额度。";
    showTestUsage(channel);
    address.value = "";
    byId("testFields").hidden = address.disabled = send.hidden = send.disabled = !!reason;
    byId("testConnect").hidden = channel.configured;
    closeTest.textContent = reason ? "知道了" : "取消";
    closeTest.disabled = false;
    send.textContent = "发送测试邮件";
    result.textContent = "";
    result.dataset.state = "";
    test.showModal();
    if (!reason) address.focus();
  }
  closeTest.onclick = resetTest;
  byId("testConnect").onclick = () => {
    const channel = testing?.channel;
    resetTest();
    if (channel) openConnection(channel);
  };
  test.oncancel = e => { e.preventDefault(); if (!testing?.busy) resetTest(); };
  byId("testForm").onsubmit = async event => {
    event.preventDefault();
    const attempt = testing;
    if (!test.open || !attempt || attempt.busy || send.disabled) return;
    const data = {id:attempt.channel.id, email:address.value.trim(), revision:attempt.revision};
    attempt.busy = true;
    send.disabled = address.disabled = closeTest.disabled = true;
    send.textContent = "发送中…";
    result.textContent = "";
    try {
      const response = await api("mail/test", data);
      if (testing !== attempt) return;
      if (!response.accepted || response.id !== data.id) throw Error("发送状态未知，请先查看收件箱。");
      result.dataset.state = "accepted";
      result.textContent = attempt.channel.name + " 已受理。请检查收件箱和垃圾邮件，收到邮件才表示送达。";
      address.value = "";
      byId("testFields").hidden = send.hidden = true;
      closeTest.textContent = "完成";
    } catch (error) {
      if (testing !== attempt) return;
      result.dataset.state = "failed";
      result.textContent = explain(error);
      send.disabled = address.disabled = false;
      send.textContent = "发送测试邮件";
      closeTest.textContent = "关闭";
    } finally {
      if (testing === attempt) {
        attempt.busy = closeTest.disabled = false;
        if (send.hidden) closeTest.focus();
        else address.focus();
        load();
      }
    }
  };
  function previewLimits() {
    if (!editing) return;
    const check = input => /^\d+$/.test(input.value) && input.validity.valid;
    const okDay = check(day), okMonth = check(month);
    const reversed = okDay && okMonth && month.valueAsNumber < day.valueAsNumber;
    function usage(input, used, codeUsed, cloudUsed, valid) {
      input.setAttribute("aria-invalid", String(!valid));
      const left = Math.max(0, input.valueAsNumber - used);
      byId(input.id + "Usage").textContent = "已用 " + used +
        "（验证码 " + (codeUsed || 0) + " · 应用 " + (cloudUsed || 0) + "）" +
        (valid ? " · 剩余 " + left : "");
    }
    usage(day, editing.usedDay, editing.codeDay, editing.cloudMailDay, okDay);
    usage(month, editing.usedMonth, editing.codeMonth, editing.cloudMailMonth, okMonth && !reversed);
    let message = "";
    if (!okDay || !okMonth) message = "请填写 1 到 " + day.max + " 之间的整数。";
    else if (reversed) message = "31 天上限不能低于 24 小时上限。";
    else if (enabled.checked && (day.valueAsNumber <= editing.usedDay || month.valueAsNumber <= editing.usedMonth)) {
      message = editing.available && !model.channels.some(c => c.id !== editing.id && c.available)
        ? "这是最后一个可用渠道。请提高上限或先启用其他渠道。"
        : "当前用量已达到新上限，此渠道将暂停发信，直到有剩余额度。";
    }
    byId("mailLimitError").textContent = message;
    return !okDay ? day : !okMonth || reversed ? month : null;
  }
  function edit(channel, input = day) {
    editing = channel;
    revision = model.revision;
    byId("mailTitle").textContent = channel.name + " · 发信设置";
    byId("mailHint").textContent = channel.sender || "尚未接入";
    position.replaceChildren(...model.channels.map((_, i) => new Option("第 " + (i + 1) + " 位", i + 1)));
    position.value = String(channel.position);
    enabled.checked = channel.enabled;
    day.max = channel.maxDay;
    month.max = channel.maxMonth;
    day.value = channel.daily;
    month.value = channel.monthly;
    byId("mailCap").textContent = "默认上限为 " + channel.defaultDay + " / " + channel.defaultMonth +
      " 次。请按服务商的免费额度填写，调整不会清零用量。";
    enabled.disabled = !channel.configured;
    byId("mailWhy").textContent = channel.configured ? "请确认平台审核通过且有免费额度，再启用注册发信。" : "可先保存额度和顺序，接入后再启用发信。";
    byId("mailError").textContent = "";
    save.textContent = "保存设置";
    previewLimits();
    dialog.showModal();
    input.focus();
    input.select();
  }
  day.oninput = month.oninput = enabled.onchange = () => {
    byId("mailError").textContent = "";
    previewLimits();
  };
  resetLimits.onclick = () => {
    day.value = editing.defaultDay;
    month.value = editing.defaultMonth;
    byId("mailError").textContent = "";
    previewLimits();
  };
  function busy(value) {
    save.disabled = byId("mailCancel").disabled = resetLimits.disabled = value;
    position.disabled = day.disabled = month.disabled = value;
    enabled.disabled = value || !editing?.configured;
  }
  byId("mailTab").onclick = () => { show(true); load(); };
  byId("accountTab").onclick = () => { show(false); refresh(); };
  byId("mailCancel").onclick = () => dialog.close();
  dialog.oncancel = e => { if (save.disabled) e.preventDefault(); };
  byId("mailForm").onsubmit = async event => {
    event.preventDefault();
    if (save.disabled || !model || !editing || !dialog.open) return;
    const invalid = previewLimits();
    if (invalid) return invalid.focus();
    const data = {revision, id:editing.id, daily:day.valueAsNumber, monthly:month.valueAsNumber};
    if (Number(position.value) !== editing.position || enabled.checked !== editing.enabled) {
      Object.assign(data, {position:Number(position.value), enabled:enabled.checked});
    }
    const current = generation;
    ++fetchId;
    busy(true);
    byId("mailError").textContent = "";
    try {
      const result = await api("mail/update", data);
      if (current !== generation) return;
      renderMail(result);
      const channel = result.channels.find(c => c.id === editing.id);
      notice.textContent = channel.name + " 已保存。近 24 小时上限 " + channel.daily +
        " 次，近 31 天上限 " + channel.monthly + " 次。";
      dialog.close();
      if (editing) byId("mailRows").querySelector('[data-provider="' + editing.id + '"] .manage-mail')?.focus();
    } catch (error) {
      if (current === generation) byId("mailError").textContent = explain(error);
    } finally { busy(false); }
  };
  function parseOptionalLimit(input) {
    const raw = input.value.trim();
    if (!raw) return 0;
    if (!/^\d+$/.test(raw)) return null;
    const n = Number(raw);
    return Number.isSafeInteger(n) && n >= 0 && n <= 1000000 ? n : null;
  }
  function updateSnippet() {
    if (!pairingBundle) return;
    byId("pairModeJson").setAttribute("aria-pressed", String(snippetMode === "json"));
    byId("pairModeCurl").setAttribute("aria-pressed", String(snippetMode === "curl"));
    if (snippetMode === "json") {
      byId("pairSnippet").value = JSON.stringify({
        app: pairingBundle.client.name,
        endpoint: pairingBundle.endpoint,
        statusEndpoint: pairingBundle.statusEndpoint,
        header: pairingBundle.header,
        key: pairingBundle.secret
      }, null, 2);
    } else {
      byId("pairSnippet").value = [
        "curl -X POST '" + pairingBundle.endpoint + "' \\",
        "  -H 'Content-Type: application/json' \\",
        "  -H '" + pairingBundle.header + ": " + pairingBundle.secret + "' \\",
        "  -d '{\"from\":\"admin@red2blue.xyz\",\"to\":[\"you@example.com\"],\"subject\":\"Hello\",\"text\":\"Hi\"}'"
      ].join("\n");
    }
  }
  function showPairingResult(result, rotated = false) {
    pairingBundle = result;
    snippetMode = "json";
    byId("clientPairTitle").textContent = (rotated ? "已轮换密钥 · " : "配对接入 · ") + result.client.name;
    byId("pairLead").textContent = rotated
      ? "旧密钥已立即失效。以下新密钥仅展示本次，关闭后无法再次查看，请尽快更新到接入方。"
      : "以下密钥仅展示这一次，关闭后无法再次查看完整内容。如遗失请点击「轮换密钥」。";
    byId("pairEndpoint").value = result.endpoint || "";
    byId("pairSecret").value = result.secret || "";
    byId("pairStatusHint").textContent = result.statusEndpoint
      ? "状态与配额检查接口：GET " + result.statusEndpoint + "（同样携带 X-Verba-Mail-Key 请求头，不发邮件）"
      : "";
    byId("pairCopyNotice").textContent = "";
    byId("clientCreateStep").hidden = true;
    byId("clientSecretStep").hidden = false;
    updateSnippet();
    if (!pairDialog.open) pairDialog.showModal();
    byId("copySecret").focus();
  }
  function closePairDialog() {
    pairingBundle = null;
    pairDialog.close();
    createForm.reset();
    for (const id of ["pairEndpoint", "pairSecret", "pairSnippet"]) byId(id).value = "";
    for (const id of ["clientCreateError", "pairCopyNotice", "pairStatusHint"]) byId(id).textContent = "";
    byId("clientCreateStep").hidden = false;
    byId("clientSecretStep").hidden = true;
    byId("clientCreateSubmit").disabled = byId("clientCreateCancel").disabled = false;
  }
  async function copyText(value, label, fallbackInput) {
    try {
      await navigator.clipboard.writeText(value);
      byId("pairCopyNotice").textContent = "已复制" + label + "。";
    } catch {
      fallbackInput?.select();
      byId("pairCopyNotice").textContent = "请手动复制选中的" + label + "。";
    }
  }
  byId("addClient").onclick = () => {
    closePairDialog();
    byId("clientPairTitle").textContent = "接入新应用";
    pairDialog.showModal();
    byId("clientName").focus();
  };
  byId("clientCreateCancel").onclick = closePairDialog;
  byId("clientPairDone").onclick = closePairDialog;
  pairDialog.oncancel = e => {
    e.preventDefault();
    if (!byId("clientCreateSubmit").disabled) closePairDialog();
  };
  byId("pairModeJson").onclick = () => { snippetMode = "json"; updateSnippet(); };
  byId("pairModeCurl").onclick = () => { snippetMode = "curl"; updateSnippet(); };
  byId("copyEndpoint").onclick = () => copyText(byId("pairEndpoint").value, "接口地址", byId("pairEndpoint"));
  byId("copySecret").onclick = () => copyText(byId("pairSecret").value, "应用密钥", byId("pairSecret"));
  byId("copySnippet").onclick = () => copyText(byId("pairSnippet").value, snippetMode === "json" ? " JSON 配置" : " cURL 示例", byId("pairSnippet"));
  createForm.onsubmit = async event => {
    event.preventDefault();
    if (byId("clientCreateSubmit").disabled || !byId("clientSecretStep").hidden) return;
    const err = byId("clientCreateError");
    err.textContent = "";
    const name = byId("clientName").value.trim();
    const daily = parseOptionalLimit(byId("clientDay"));
    const monthly = parseOptionalLimit(byId("clientMonth"));
    if (!name) { err.textContent = "请填写应用名称。"; return byId("clientName").focus(); }
    if (daily === null || monthly === null || (daily > 0 && monthly > 0 && monthly < daily)) {
      err.textContent = "限额请填 0 至 1,000,000 的整数，且 31 天上限不能低于 24 小时上限。";
      return;
    }
    const submitBtn = byId("clientCreateSubmit"), cancelBtn = byId("clientCreateCancel");
    submitBtn.disabled = cancelBtn.disabled = true;
    const current = generation;
    try {
      ++fetchId;
      const result = await api("mail/clients/create", {name, daily, monthly});
      if (current !== generation) return;
      renderMail(result.mail);
      notice.textContent = "已生成「" + result.client.name + "」的独立密钥。";
      showPairingResult(result, false);
    } catch (e) {
      if (current === generation) err.textContent = explain(e);
    } finally {
      submitBtn.disabled = cancelBtn.disabled = false;
    }
  };
  function closeEditClient() {
    editingClient = null;
    editClientDialog.close();
    editClientForm.reset();
    byId("clientEditError").textContent = byId("clientEditHint").textContent = "";
    byId("clientEditSave").disabled = byId("clientEditCancel").disabled = false;
  }
  function openEditClient(client) {
    closeEditClient();
    editingClient = client;
    byId("clientEditTitle").textContent = client.name + " · 应用设置";
    byId("clientEditHint").textContent = "当前密钥前缀 " + client.keyPrefix + "… · 创建于 " + date(client.created);
    byId("editClientName").value = client.name;
    byId("editClientDay").value = client.daily || "";
    byId("editClientMonth").value = client.monthly || "";
    byId("editClientEnable").checked = client.enabled;
    editClientDialog.showModal();
    byId("editClientName").focus();
  }
  byId("clientEditCancel").onclick = closeEditClient;
  editClientDialog.oncancel = e => { e.preventDefault(); if (!byId("clientEditSave").disabled) closeEditClient(); };
  editClientForm.onsubmit = async event => {
    event.preventDefault();
    if (!editingClient || byId("clientEditSave").disabled) return;
    const err = byId("clientEditError");
    err.textContent = "";
    const name = byId("editClientName").value.trim();
    const daily = parseOptionalLimit(byId("editClientDay"));
    const monthly = parseOptionalLimit(byId("editClientMonth"));
    if (!name) { err.textContent = "请填写应用名称。"; return byId("editClientName").focus(); }
    if (daily === null || monthly === null || (daily > 0 && monthly > 0 && monthly < daily)) {
      err.textContent = "限额请填 0 至 1,000,000 的整数，且 31 天上限不能低于 24 小时上限。";
      return;
    }
    const target = editingClient, current = generation;
    byId("clientEditSave").disabled = byId("clientEditCancel").disabled = true;
    try {
      ++fetchId;
      const updated = await api("mail/clients/update", {
        id: target.id, name, daily, monthly, enabled: byId("editClientEnable").checked
      });
      if (current !== generation) return;
      renderMail(updated);
      notice.textContent = "应用「" + name + "」设置已保存。";
      closeEditClient();
    } catch (e) {
      if (current === generation) err.textContent = explain(e);
    } finally {
      byId("clientEditSave").disabled = byId("clientEditCancel").disabled = false;
    }
  };
  function closeConfirmDialog() {
    pendingConfirm = null;
    confirmDialog.close();
    byId("clientConfirmError").textContent = "";
    byId("clientConfirmOk").disabled = byId("clientConfirmCancel").disabled = false;
  }
  function openConfirm(action, client) {
    closeConfirmDialog();
    pendingConfirm = {action, client};
    const rotating = action === "rotate";
    byId("clientConfirmTitle").textContent = rotating ? "轮换「" + client.name + "」密钥？" : "撤销应用「" + client.name + "」？";
    byId("clientConfirmDetail").textContent = rotating
      ? "将生成新的独立密钥，原前缀 " + client.keyPrefix + "… 会立即失效，原有统计与限额保留。"
      : "撤销后该应用的密钥会立即失效，无法再调用发信接口。此操作不可恢复。";
    const okBtn = byId("clientConfirmOk");
    okBtn.textContent = rotating ? "确认轮换" : "确认撤销";
    okBtn.className = rotating ? "primary" : "danger";
    confirmDialog.showModal();
  }
  byId("clientConfirmCancel").onclick = closeConfirmDialog;
  confirmDialog.oncancel = e => { e.preventDefault(); if (!byId("clientConfirmOk").disabled) closeConfirmDialog(); };
  byId("clientConfirmOk").onclick = async () => {
    if (!pendingConfirm || byId("clientConfirmOk").disabled) return;
    const {action, client} = pendingConfirm, current = generation;
    byId("clientConfirmOk").disabled = byId("clientConfirmCancel").disabled = true;
    byId("clientConfirmError").textContent = "";
    try {
      ++fetchId;
      if (action === "rotate") {
        const result = await api("mail/clients/rotate", {id: client.id});
        if (current !== generation) return;
        closeConfirmDialog();
        renderMail(result.mail);
        notice.textContent = "已轮换「" + result.client.name + "」密钥，旧密钥已失效。";
        showPairingResult(result, true);
      } else {
        const updated = await api("mail/clients/delete", {id: client.id});
        if (current !== generation) return;
        closeConfirmDialog();
        renderMail(updated);
        notice.textContent = "已撤销接入应用「" + client.name + "」。";
      }
    } catch (e) {
      if (current === generation) byId("clientConfirmError").textContent = explain(e);
    } finally {
      byId("clientConfirmOk").disabled = byId("clientConfirmCancel").disabled = false;
    }
  };
  return {clear, load};
})();
window.addEventListener("pagehide", () => lock("", true));
window.addEventListener("pageshow", e => { if (e.persisted) refresh(); });
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && expiry && Date.now() >= expiry) lock("登录已过期，请重新登录。");
});
if (location.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(location.hostname)) {
  location.replace("https://" + location.host + "/");
} else {
  refresh();
}
