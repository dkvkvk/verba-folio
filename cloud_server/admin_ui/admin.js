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
  return error instanceof TypeError || error.name === "TimeoutError" || error instanceof SyntaxError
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
  const mail = data.mail || {};
  const names = {resend:"Resend（主）", mailjet:"Mailjet（备）"};
  const current = (mail.resend && mail.resend.day < mail.resend.day_limit && mail.resend.month < mail.resend.month_limit)
    ? "Resend" : "Mailjet";
  byId("mailStatus").textContent = "当前优先：" + current + "；本地硬限制为免费额度的 90%，与服务商后台统计可能略有差异。";
  byId("mailProviders").replaceChildren(...Object.keys(names).map(name => {
    const m = mail[name] || {day:0, month:0, day_limit:0, month_limit:0};
    const row = document.createElement("div");
    const pct = m.day_limit ? Math.round(m.day * 100 / m.day_limit) : 0;
    row.textContent = names[name] + "：今日 " + m.day + "/" + m.day_limit + "（" + pct + "%），本月 "
      + m.month + "/" + m.month_limit + (pct >= 100 ? "，已耗尽自动切换" : pct >= 80 ? "，接近上限" : "");
    const bar = document.createElement("progress");
    bar.max = m.day_limit || 1; bar.value = Math.min(m.day, bar.max);
    row.append(bar);
    return row;
  }));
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
byId("refresh").onclick = () => refresh();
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
