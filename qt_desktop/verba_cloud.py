"""Opt-in Verba Cloud. One session per profile. Never send plaintext or follow redirects."""
import hashlib
import json
import re
import time
import uuid
from dataclasses import dataclass
from urllib.parse import urlsplit

import httpx

from cloud_sync import (ENCRYPTED_FORMAT, MAX_CLOUD_BYTES, decrypt_payload, encrypt_payload,
                        _serialize_payload)
from verba_merge import business, changes, merge, recover, recoverable, validate


def require(condition, message="云端响应无效，未覆盖档案。"):
    if not condition:
        raise ValueError(message)


def endpoint(raw):
    url = urlsplit(raw.strip())
    require(url.hostname and url.username is None and url.port != 0 and not url.fragment and not url.query
            and not any(c.isspace() or c == "\\" for c in raw.strip()) and url.path in ("", "/", "/v1", "/v1/")
            and (url.scheme == "https" or (url.scheme == "http" and url.hostname in ("127.0.0.1", "localhost", "::1"))),
            "请输入独立的 HTTPS 同步地址。本机调试可用 http://127.0.0.1:8787。")
    return f"{url.scheme}://{url.netloc}/v1"


def identifier(value):
    return isinstance(value, str) and re.fullmatch("[a-f0-9]{32}", value)


class CloudError(RuntimeError):
    def __init__(self, status, delay=0, *, revoked=False, unknown_device=False):
        self.status = status
        self.delay = delay
        self.revoked = revoked
        self.unknown_device = unknown_device
        super().__init__({
            0: "连接中断，学习记录保留在本机，联网后可重试。",
            401: "授权已过期或被撤销，请重新配对。",
            403: "当前设备尚未获准，请检查配对状态。",
            404: "同步地址或历史版本不存在。",
            409: "档案或设备状态已变化，请重新登录。",
            412: "云端仍有新记录，请重新预览合并。",
            413: "加密档案超过 9 MiB，请改用文件备份。",
            429: f"操作较频繁，请在 {delay} 秒后重试。",
        }.get(status, "同步服务暂不可用，保留本机记录，稍后可重试。"))


@dataclass(frozen=True)
class Remote:
    payload: dict | None
    tag: str | None


class VerbaClient:
    """All calls, including credential rotation, are serialized by the caller's SyncGate."""
    def __init__(self, address, grant=None, *, transport=None, active=lambda: True, rotated=lambda: None):
        self.base = endpoint(address)
        self.transport = transport
        self.active = active
        self.rotated = rotated
        self.grant = self.ticket = self.cached = self.pending = None
        self.retry_at = 0
        self.account_key = ""
        if grant:
            self.accept(grant, restored=True)

    def accept(self, data, *, restored=False):
        require(identifier(data.get("archive")) and identifier(data.get("device"))
                and all(re.fullmatch(r"[A-Za-z0-9_-]{32,128}", str(data.get(k))) for k in ("access", "refresh"))
                and type(data.get("expires_in")) is int and data["expires_in"] > 0)
        if self.grant:
            require(all(self.grant[k] == data[k] for k in ("archive", "device")))
        require(data.get("sync_mode") in (None, "account", "passphrase"))
        require(not self.mode or self.mode == data.get("sync_mode"), "档案同步方式已变化，请重新登录。")
        self.grant = {k: data[k] for k in ("access", "refresh", "archive", "device", "expires_in", "sync_mode", "username") if k in data}
        self.expires = 0 if restored else time.monotonic() + data["expires_in"]
        self.ticket = None
        if not restored:
            self.rotated()
        return data.get("recovery")

    @property
    def mode(self):
        return (self.grant or {}).get("sync_mode")

    @property
    def resolving_mode(self):
        return bool(self.grant and not self.mode and self.expires == 0)

    @property
    def profile_id(self):
        return hashlib.sha256((self.base + "/" + self.grant["archive"]).encode()).hexdigest()

    def refresh_if_needed(self):
        require(self.grant, "请先配对。")
        if self.expires <= time.monotonic() + 15:
            self.accept(self.request("/session/refresh", "POST", {"refresh": self.grant["refresh"]}, auth=False))

    def account_secret(self):
        require(self.mode == "account")
        if not self.account_key:
            data = self.request("/archive/key")
            key = data.get("key")
            require(data.get("archive") == self.grant["archive"] and isinstance(key, str)
                    and re.fullmatch("[0-9a-f]{64}", key) and hashlib.sha256(key.encode()).hexdigest() == data.get("key_id"))
            self.account_key = key
        return self.account_key

    def request(self, path, method="GET", data=None, *, auth=True, headers=None, archive=False):
        require(self.active(), "任务已取消。")
        headers = dict(headers or {})
        if self.retry_at > time.monotonic():
            raise CloudError(429, int(self.retry_at - time.monotonic()) + 1)
        if auth:
            self.refresh_if_needed()
            headers["Authorization"] = "Bearer " + self.grant["access"]
        body = None
        if data is not None:
            body = _serialize_payload(data, max_bytes=MAX_CLOUD_BYTES if archive else 8192).encode()
            headers["Content-Type"] = "application/json"
        try:
            with httpx.Client(transport=self.transport, timeout=httpx.Timeout(30, connect=8),
                              follow_redirects=False, trust_env=False) as http:
                with http.stream(method, self.base + path, content=body, headers=headers) as response:
                    require(self.active(), "任务已取消。")
                    status = response.status_code
                    tag = response.headers.get("etag", "")
                    if archive and path == "/archive" and method == "GET":
                        if status == 304:
                            require(self.cached and tag == self.cached[1] and tag == headers.get("If-None-Match"))
                            return self.cached
                        if status == 204:
                            require(not self.cached and response.headers.get("X-Archive-State") == "empty")
                            return None, None
                    if status != 200:
                        if status == 401 and auth:
                            self.expires = 0
                        if (status == 401 and (auth or path == "/session/refresh")
                                or status == 404 and path.startswith("/devices/")):
                            try:
                                chunk = next(response.iter_bytes(2049), b"")
                                reason = json.loads(chunk) if len(chunk) <= 2048 else None
                            except ValueError:
                                reason = None
                            if isinstance(reason, dict):
                                if status == 401 and reason.get("error") == "sign_in_again":
                                    raise CloudError(401, revoked=True)
                                if status == 404 and reason.get("error") == "unknown_device":
                                    raise CloudError(404, unknown_device=True)
                        delay = 0
                        if status == 429:
                            raw = response.headers.get("retry-after", "")
                            delay = min(3600, max(1, int(raw))) if re.fullmatch("[0-9]{1,6}", raw) else 60
                            self.retry_at = time.monotonic() + delay
                        raise CloudError(status, delay)
                    require(response.headers.get("content-type", "").split(";")[0].lower() == "application/json")
                    if archive:
                        require(re.fullmatch('"[0-9a-f]{32}"', tag))
                    limit = MAX_CLOUD_BYTES if archive and method == "GET" else 65536
                    buf = bytearray()
                    for part in response.iter_bytes(65536):
                        require(self.active(), "任务已取消。")
                        require(len(buf) + len(part) <= limit, "响应过大，已中止同步。")
                        buf.extend(part)
                    obj = json.loads(buf)
                    require(isinstance(obj, dict))
                    return (obj, tag) if archive else obj
        except httpx.HTTPError:
            raise CloudError(0) from None

    def join(self, code, name):
        require(not self.grant)
        data = {"code": code.strip(), "name": name.strip()}
        if re.fullmatch("[A-F0-9]{12}", code.strip().upper()):
            data["code"] = code.strip().upper()
            claim = self.request("/pairings/claim", "POST", data, auth=False)
            require(identifier(claim.get("id")) and isinstance(claim.get("ticket"), str))
            self.ticket = claim["ticket"]
            return None
        return self.accept(self.request("/pairings", "POST", data, auth=False))

    def email_required(self):
        try:
            required = self.request("/accounts/registration", auth=False).get("email_required")
            require(type(required) is bool)
            return required
        except CloudError as exc:
            if exc.status in (404, 405):
                return False
            raise

    def email_code(self, code, email):
        try:
            result = self.request("/accounts/email-code", "POST", {"code": code, "email": email}, auth=False)
            require(result.get("ok") is True)
        except CloudError as exc:
            if exc.status in (400, 401):
                raise ValueError("请核对邀请码和邮箱地址。") from None
            if exc.status == 429:
                raise ValueError("发送次数已达上限，请稍后重试。") from None
            raise

    def account(self, username, password, name, code=None, email=None, pin=None):
        require(not self.grant)
        data = {"username": username.strip(), "password": password, "name": name.strip()}
        if code is not None:
            data["code"] = code.strip()
            if email and code.startswith("invite-"):
                data.update(email=email.strip(), email_code=pin)
        try:
            return self.accept(self.request("/accounts/" + ("register" if code is not None else "login"),
                                            "POST", data, auth=False))
        except CloudError as exc:
            if exc.status in (400, 401, 409):
                if code is None:
                    raise ValueError("用户名或登录密码不正确。") from None
                if email:
                    raise ValueError("注册未完成，请检查用户名、邀请码和最新的邮箱验证码。") from None
                field = "恢复码" if code.startswith("recover-") else "邀请码"
                raise ValueError(f"请检查用户名、密码和{field}。") from None
            raise

    def complete(self):
        require(self.ticket and not self.grant)
        self.accept(self.request("/pairings/complete", "POST", {"ticket": self.ticket}, auth=False))

    def pair(self):
        return self.request("/pairings", "POST", {})["code"]

    def approve(self, uid):
        require(identifier(uid))
        self.request("/pairings/approve", "POST", {"id": uid})

    def devices(self):
        rows = self.request("/devices").get("devices")
        require(isinstance(rows, list))
        ids = set()
        for row in rows:
            require(isinstance(row, dict) and identifier(row.get("id")) and row["id"] not in ids
                    and isinstance(row.get("name"), str) and 1 <= len(row["name"].strip()) <= 48
                    and row["name"].isprintable() and type(row.get("seen")) is int
                    and 0 < row["seen"] < 253402214400)
            ids.add(row["id"])
        current = self.grant["device"]
        require(current in ids)
        return sorted(rows, key=lambda row: (row["id"] != current, -row["seen"]))

    def revoke(self, uid):
        require(identifier(uid) and self.grant["device"] != uid)
        try:
            require(self.request("/devices/" + uid, "DELETE").get("ok") is True)
        except CloudError as error:
            if not error.unknown_device:
                raise
            return False
        return True

    def delete_account(self, password):
        try:
            result = self.request("/accounts/delete", "POST", {"password": password})
        except CloudError as exc:
            if exc.status == 400:
                raise ValueError("请核对当前密码，账号未删除。") from None
            raise
        require(result.get("ok") is True, "未确认删除成功，请重新登录核对。")

    def logout(self):
        try:
            if self.grant:
                self.request("/session", "DELETE")
        finally:
            self.grant = self.cached = self.pending = self.ticket = None
            self.account_key = ""

    def pull(self, secret, version=None):
        require(secret.strip(), "请填写同步口令。")
        require(version is None or (type(version) is int and version > 0))
        path = "/versions/" + str(version) if version else "/archive"
        headers = {"If-None-Match": self.cached[1]} if self.cached and not version else {}
        obj, tag = self.request(path, headers=headers, archive=True)
        if obj is None:
            return Remote(None, None)
        require(obj.get("format") == ENCRYPTED_FORMAT, "仅接受加密档案。")
        payload = validate(decrypt_payload(obj, secret))
        if not version:
            self.cached = obj, tag
        return Remote(payload, tag)

    def prepare(self, payload, secret, tag):
        require(secret.strip() and (tag is None or re.fullmatch('"[a-f0-9]{32}"', tag)))
        key = (tag, business(payload), hashlib.sha256(secret.encode()).digest())
        if not self.pending or key != self.pending[0]:
            self.pending = key, encrypt_payload(validate(payload), secret), uuid.uuid4().hex
        return self.pending

    def put(self, prepared):
        (tag, _, key_hash), wire, nonce = prepared
        require(wire.get("format") == ENCRYPTED_FORMAT)
        headers = {"If-Match": tag} if tag else {"If-None-Match": "*"}
        if self.account_key and hashlib.sha256(self.account_key.encode()).digest() == key_hash:
            headers["X-Verba-Key-Id"] = key_hash.hex()
        result, revision = self.request("/archive", "PUT", wire, archive=True,
                                        headers={**headers, "Idempotency-Key": nonce})
        require(type(result.get("version")) is int and result["version"] > 0)
        self.cached = wire, revision
        self.pending = None
        return revision


def synchronize(api, secret, *, read, commit, confirm, repeat="", automatic=False, version=None,
                choose=None, backup=None):
    """Worker-side loop. UI callbacks are synchronous, guarded and executed on the GUI thread."""
    require(not automatic or version is None, "请手动选择要恢复的记录。")
    managed = not secret and api.mode == "account"
    if managed:
        secret = repeat = api.account_secret()
    require(secret.strip(), "请填写同步口令。")
    past = api.pull(secret, version).payload if version else None
    for attempt in range(3):
        local = validate(read())
        before = business(local)
        remote = api.pull(secret)
        if not remote.payload:
            require(not past and (managed or (not automatic and repeat == secret)), "首次上传请重复输入一致的同步口令。")
        result = merge(local, remote.payload)
        if past:
            selected = choose(recoverable(past, result))
            if not selected:
                return None
            result = recover(result, selected)
        summary = changes(local, remote.payload, result)
        if automatic and not managed and api.mode != "passphrase":
            require(summary["local"] and not summary["deleted"] and not summary["remote_deleted"],
                    "本机为空或有删除变更，请手动预览。")
        elif not automatic:
            if not confirm(summary):
                return None
            if business(read()) != before or api.pull(secret).tag != remote.tag:
                continue
        after = business(result)
        send = after != business(remote.payload)
        prepared = api.prepare(result, secret, remote.tag) if send else None
        if past and not backup(encrypt_payload(local, secret)):
            return None
        if not api.active() or business(read()) != before:
            continue
        expected = before
        if before != after:
            expected = commit(before, result)
            if not expected:
                continue
            if expected is True:
                expected = after
        # An edit while a PUT is in flight must remain dirty even after a successful reply.
        saved = read()
        current = business(saved)
        # The importer can normalize records. Only reuse the prepared upload if it
        # already covers any changes visible after the multi-file write.
        if current != expected or (current != after and business(merge(saved, result)) != after):
            past = None
            continue
        if not api.active():
            raise ValueError("任务已取消。")
        try:
            tag = api.put(prepared) if send else remote.tag
        except CloudError as exc:
            if exc.status != 412 or attempt == 2:
                raise
            # A chosen historical item is now a regular local edit. Re-merge on CAS conflict.
            past = None
            continue
        api.pending = None
        return {"tag": tag, "sent": send, "clean": business(read()) == current, "digest": current}
    raise ValueError("同步期间记录持续变化，请稍后重新预览。")
