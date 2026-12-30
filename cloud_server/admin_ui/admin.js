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
    mail_test_auth: "服务商拒绝发信。请先检查账号是否已获批或被暂停，再核对密钥和发件域名。",
    mail_test_rejected: "服务商拒绝了本次发送。请检查发件人、收件地址及平台审核状态。",
    mail_test_unknown: "暂时无法确认服务商是否受理。请先查看收件箱，避免重复发送。",
    mail_protected: "无法安全更新该渠道的配置，原有密钥未更改。",
    mail_key_format: "请粘贴完整密钥，不要包含空格、换行或 Bearer 前缀。",
    mail_save_failed: "未能确认保存结果，请刷新后查看接入状态。",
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
    if (seconds < 86400) inviteTimer = setTimeout(() => refresh(), seconds * 1000);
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
    desc.append(element("code", invite.id), element("small", date(invite.expires) + " 到期"));
    li.append(desc, revoke);
    return li;
  }));
  byId("noInvites").hidden = data.invites.length > 0;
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

function showInvite(invite) {
  const issuing = !invite;
  revokeId = invite?.id;
  byId("modalTitle").textContent = issuing ? "生成邀请码" : "撤销这条邀请？";
  byId("detail").textContent = issuing ? "每个码只能注册一个账号。"
    : "编号 " + invite.id + " 的邀请码将立即失效，无法恢复。";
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
modal.onclose = () => { byId("code").value = ""; revokeId = null; };
modal.oncancel = e => { if (byId("confirm").disabled) e.preventDefault(); };
byId("confirm").onclick = async () => {
  if (!byId("options").hidden) {
    byId("confirm").disabled = byId("dismiss").disabled = true;
    try {
      const {items} = await api("invites", {count:Number(byId("count").value), lifetime:Number(byId("lifetime").value)});
      byId("modalTitle").textContent = "已生成 " + items.length + " 个邀请码";
      byId("detail").textContent = date(items[0].expires) + " 到期。完整码仅显示本次，请复制保存。";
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
  const keyNames = {resend:"API Key", postmark:"Server API Token", sender:"API Key", mailtrap:"API Token",
    mailjet:"API Key", elastic:"API Key"};
  const defaultSenders = {resend:"verify@mail.red2blue.xyz", sender:"noreply@red2blue.xyz", mailtrap:"verify@notify.red2blue.xyz",
    mailjet:"verify@notify.red2blue.xyz"};
  let connecting = null;
  let testing = null;
  const values = ["mailFirst", "mailReady", "mailAccepted", "mailFailed"];
  let model, editing, revision, fetchId = 0;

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
    resetTest();
    resetConnection();
    show(false);
    byId("mailData").hidden = true;
    for (const id of [...values, "mailAcceptedSplit", "mailRows", "mailNotice", "mailHint", "mailTitle",
                      "mailCap", "mailUpdated", "mailError", "mailWhy", "mailLimitError",
                      "mailDayUsage", "mailMonthUsage"]) byId(id).replaceChildren();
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
    const split = element("span", "验证码 " + (codeValue || 0) + " · cloud-mail " + (cloudValue || 0));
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
  function renderMail(data) {
    model = data;
    const channels = data.channels, live = channels.filter(p => p.available);
    const sum = prop => channels.reduce((n, p) => n + (p[prop] || 0), 0);
    byId("mailUpdated").textContent = "验证码、cloud-mail 与测试邮件 · 更新于 " + date(data.now).slice(11);
    byId("mailFirst").textContent = live[0]?.name || "暂无";
    byId("mailReady").textContent = live.length + " / " + channels.length;
    byId("mailAccepted").textContent = sum("accepted");
    byId("mailAcceptedSplit").textContent = "验证码 " + sum("codeAccepted") + " · cloud-mail " + sum("cloudMailAccepted");
    byId("mailFailed").textContent = sum("failed");
    byId("mailRows").replaceChildren(...channels.map(p => row(p, live[0])));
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
        "（验证码 " + (codeUsed || 0) + " · cloud-mail " + (cloudUsed || 0) + "）" +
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
