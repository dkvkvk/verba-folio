from __future__ import annotations

import hashlib
import json
from pathlib import Path
import random
import re
import shutil
import ssl
import time
from urllib.parse import quote, urlparse
import urllib.request
from uuid import uuid4

from PySide6.QtCore import QThreadPool, Qt
from PySide6.QtGui import QColor, QFont, QTextCharFormat, QTextCursor
from PySide6.QtWidgets import (
    QApplication, QCheckBox, QDialog, QFileDialog, QHBoxLayout, QLineEdit,
    QMessageBox, QPlainTextEdit, QProgressBar, QSlider, QSpinBox, QTextEdit,
    QVBoxLayout, QWidget,
)

from runtime import ASSETS, Cancelled, read_json, write_json
from ui import (
    ChoiceBox, Job, box, button, choose, divider, label, metric_strip,
    scroll_body, theme_colors, toolbar,
)

REPO_SLUG = "dkvkvk/verba-folio"
MAX_FILE_BYTES = 5 * 1024 * 1024
BUNDLE_FORMAT = "verba-folio-plugin-bundle-1"
VALID_VIEWS = frozenset({"lexicon", "guide", "grammar", "planner", "calculator"})
USER_AGENT = "VerbaFolioDesktop/4.3 (+https://github.com/dkvkvk/verba-folio)"

DEFAULT_REGISTRY_URLS = (
    f"https://raw.githubusercontent.com/{REPO_SLUG}/main/plugins/registry.json",
    f"https://cdn.jsdelivr.net/gh/{REPO_SLUG}@main/plugins/registry.json",
)
DEFAULT_FILE_BASES = (
    f"https://raw.githubusercontent.com/{REPO_SLUG}/main/plugins/",
    f"https://cdn.jsdelivr.net/gh/{REPO_SLUG}@main/plugins/",
)

OPTIONAL_MODULES = (
    ("listening", "听音辨微", "四六级听力真题音频精听与 A–B 复读"),
    ("studio", "写译专项", "限时作文/翻译工坊与五维自评"),
    ("study", "学情析微", "备考准备度、热力图与成绩曲线"),
    ("report", "题库总览", "本机题库与分题型覆盖率总览"),
    ("assistant", "AI 研习助教", "自定义接口的真题答疑与润色"),
)

CATEGORY_ORDER = ("词汇突破", "阅读精解", "写作翻译", "听力口语", "备考工具")

_ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,48}$")
_REL_RE = re.compile(r"^[A-Za-z0-9._/-]+$")
_SHA_RE = re.compile(r"^[a-f0-9]{64}$", re.IGNORECASE)
_LOGIC_RE = re.compile(
    r"\b(although|though|whereas|while|however|nevertheless|nonetheless|therefore|thus|hence|"
    r"consequently|because|since|unless|until|provided|despite|instead|rather than|moreover|"
    r"furthermore|yet|but)\b",
    re.IGNORECASE,
)
_CLAUSE_RE = re.compile(
    r"\b(which|that|who|whom|whose|where|when|whereby|wherein|whether|what|whatever|whoever)\b",
    re.IGNORECASE,
)
_MASTER_RE = re.compile(
    r"(\u2014[^\u2014]{4,90}\u2014|--[^-]{4,90}--|\([^()]{4,90}\)|"
    r"\b(?:although|though|whereas|while|however|nevertheless|nonetheless|therefore|thus|hence|"
    r"consequently|because|since|unless|until|provided|despite|instead|rather than|moreover|"
    r"furthermore|yet|but|which|that|who|whom|whose|where|when|whereby|wherein|whether|what|"
    r"whatever|whoever)\b)",
    re.IGNORECASE,
)


def safe_plugin_id(plugin_id: str) -> bool:
    return isinstance(plugin_id, str) and bool(_ID_RE.match(plugin_id))


def safe_rel_path(rel: str) -> bool:
    if not isinstance(rel, str) or not rel or len(rel) > 200:
        return False
    if rel.startswith(("/", "\\")) or ".." in rel or "\\" in rel:
        return False
    return bool(_REL_RE.match(rel))


def validate_mirror_base(raw: str) -> str:
    clean = str(raw or "").strip()
    if not clean:
        return ""
    parsed = urlparse(clean)
    if not parsed.scheme or not parsed.netloc:
        raise ValueError("镜像地址格式无效，请输入完整的 https:// 地址")
    if parsed.username or parsed.password:
        raise ValueError("镜像地址不允许包含账号凭证")
    host = (parsed.hostname or "").lower()
    is_local = host in ("127.0.0.1", "localhost")
    if parsed.scheme != "https" and not (parsed.scheme == "http" and is_local):
        raise ValueError("插件镜像仅支持 HTTPS（本机测试允许 localhost / 127.0.0.1）")
    if ".." in parsed.path or parsed.query or parsed.fragment:
        raise ValueError("镜像基地址不能包含 ..、查询参数或锚点")
    return clean.rstrip("/")


def compare_semver(a: str, b: str) -> int:
    def parts(raw):
        out = []
        for token in str(raw or "0.0.0").split(".")[:3]:
            try:
                out.append(int(token))
            except ValueError:
                out.append(0)
        while len(out) < 3:
            out.append(0)
        return tuple(out)

    pa, pb = parts(a), parts(b)
    return (pa > pb) - (pa < pb)


def format_bytes(size: int) -> str:
    n = max(0, int(size or 0))
    if n < 1024:
        return f"{n} B"
    if n < 1024 * 1024:
        return f"{n / 1024:.1f} KiB"
    return f"{n / (1024 * 1024):.2f} MiB"


def validate_registry(raw) -> dict:
    if not isinstance(raw, dict) or not isinstance(raw.get("plugins"), list):
        raise ValueError("插件目录格式无效")
    plugins = []
    for item in raw["plugins"]:
        if not isinstance(item, dict) or not safe_plugin_id(item.get("id", "")) or not isinstance(item.get("name"), str):
            continue
        files = item.get("files")
        if not isinstance(files, list) or not files:
            continue
        clean_files = []
        ok = True
        for f in files:
            if not isinstance(f, dict) or not safe_rel_path(f.get("path", "")):
                ok = False
                break
            b = f.get("bytes")
            sha = str(f.get("sha256") or "").lower()
            if not isinstance(b, int) or b <= 0 or b > MAX_FILE_BYTES or not _SHA_RE.match(sha):
                ok = False
                break
            clean_files.append({"path": f["path"], "bytes": b, "sha256": sha})
        if not ok:
            continue
        plugins.append({
            "id": item["id"],
            "name": item["name"],
            "version": str(item.get("version") or "1.0.0"),
            "category": str(item.get("category") or "备考工具"),
            "author": str(item.get("author") or "Verba Folio Official"),
            "tabTitle": str(item.get("tabTitle") or item["name"]),
            "tabDesc": str(item.get("tabDesc") or item.get("description") or ""),
            "description": str(item.get("description") or ""),
            "view": str(item.get("view") or "guide"),
            "tags": [str(t) for t in (item.get("tags") or [])],
            "guide": [str(g) for g in (item.get("guide") or [])],
            "platforms": [str(p) for p in (item.get("platforms") or ["web", "desktop", "android"])],
            "totalBytes": int(item.get("totalBytes") or sum(f["bytes"] for f in clean_files)),
            "entry": item.get("entry") if isinstance(item.get("entry"), dict) else {"data": "data.json"},
            "files": clean_files,
        })
    return {
        "schemaVersion": int(raw.get("schemaVersion") or 1),
        "repository": str(raw.get("repository") or REPO_SLUG),
        "plugins": plugins,
    }


def analyze_sentence(sentence: str) -> tuple[list[tuple[str, str]], dict, list[str]]:
    clean = (sentence or "").strip()
    if not clean:
        return [], {"words": 0, "logic": 0, "clauses": 0, "inserts": 0}, []
    words = len([w for w in clean.split() if w])
    tokens = []
    last = 0
    logic = clauses = inserts = 0
    for match in _MASTER_RE.finditer(clean):
        if match.start() > last:
            tokens.append(("plain", clean[last:match.start()]))
        text = match.group(0)
        if text.startswith(("\u2014", "--", "(")):
            kind = "insert"
            inserts += 1
        elif _LOGIC_RE.fullmatch(text):
            kind = "logic"
            logic += 1
        elif _CLAUSE_RE.fullmatch(text):
            kind = "clause"
            clauses += 1
        else:
            kind = "plain"
        tokens.append((kind, text))
        last = match.end()
    if last < len(clean):
        tokens.append(("plain", clean[last:]))
    advice = []
    if inserts:
        advice.append(f"识别到 {inserts} 处破折号/括号插入语：第一遍阅读先跳过，直接连接前后主谓宾。")
    if clauses:
        advice.append(f"识别到 {clauses} 个从句引导词：按从句切分意群，先抓无引导词的主句谓语。")
    if logic:
        advice.append(f"识别到 {logic} 个逻辑信号词：重点留意转折或让步后的作者真实观点。")
    if words >= 28:
        advice.append(f"全句共 {words} 词，属于典型考研/六级长难句，建议按标点与从句拆成 3–4 段顺译。")
    if not advice:
        advice.append("句式主干清晰，可直接按语序精读。")
    return tokens, {"words": words, "logic": logic, "clauses": clauses, "inserts": inserts}, advice


def _http_get_bytes(url: str, timeout: float = 15.0, stop=None) -> bytes:
    if stop is not None and stop.is_set():
        raise Cancelled()
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    ctx = ssl.create_default_context()
    with urllib.request.urlopen(req, timeout=timeout, context=ctx) as resp:
        if getattr(resp, "status", 200) != 200:
            raise OSError(f"HTTP {resp.status}")
        chunks = []
        total = 0
        while True:
            if stop is not None and stop.is_set():
                raise Cancelled()
            chunk = resp.read(32768)
            if not chunk:
                break
            total += len(chunk)
            if total > MAX_FILE_BYTES + 65536:
                raise ValueError("远端文件超出安全大小上限")
            chunks.append(chunk)
        return b"".join(chunks)


class PluginManager:
    def __init__(
        self,
        profile: Path,
        *,
        registry_urls=DEFAULT_REGISTRY_URLS,
        file_bases=DEFAULT_FILE_BASES,
        fetcher=None,
        local_plugins_dir: Path | None = None,
    ):
        self.profile = Path(profile)
        self.root = self.profile / "plugins"
        self.state_path = self.root / "state.json"
        self.cache_path = self.root / "registry-cache.json"
        self.registry_urls = tuple(registry_urls)
        self.file_bases = tuple(file_bases)
        self._fetcher = fetcher or _http_get_bytes
        repo_plugins = Path(__file__).resolve().parent.parent / "plugins"
        self.local_plugins_dir = local_plugins_dir if local_plugins_dir is not None else (repo_plugins if repo_plugins.is_dir() else None)
        self._state = self._load_state()
        self.catalog = self._load_initial_catalog()

    def _bundled_registry_path(self) -> Path | None:
        candidates = (
            ASSETS / "plugins-registry.json",
            Path(__file__).resolve().parent.parent / "web" / "plugins-registry.json",
            Path(__file__).resolve().parent.parent / "plugins" / "registry.json",
        )
        for path in candidates:
            if path.is_file():
                return path
        return None

    def _load_state(self) -> dict:
        raw = read_json(self.state_path, {})
        if not isinstance(raw, dict):
            raw = {}
        installed = raw.get("installed")
        if not isinstance(installed, dict):
            installed = {}
        hidden = raw.get("hidden_modules")
        if not isinstance(hidden, list):
            hidden = []
        planner = raw.get("planner_checks")
        if not isinstance(planner, dict):
            planner = {}
        mirror = ""
        try:
            mirror = validate_mirror_base(raw.get("mirror_base") or "")
        except ValueError:
            mirror = ""
        return {
            "installed": installed,
            "hidden_modules": [str(m) for m in hidden],
            "planner_checks": planner,
            "mirror_base": mirror,
        }

    def mirror_base(self) -> str:
        return str(self._state.get("mirror_base") or "")

    def set_mirror_base(self, raw: str) -> str:
        clean = validate_mirror_base(raw)
        self._state["mirror_base"] = clean
        self._save_state()
        return clean

    def _effective_registry_urls(self) -> tuple[str, ...]:
        mirror = self.mirror_base()
        return (f"{mirror}/registry.json", *self.registry_urls) if mirror else self.registry_urls

    def _effective_file_bases(self) -> tuple[str, ...]:
        mirror = self.mirror_base()
        return (f"{mirror}/", *self.file_bases) if mirror else self.file_bases

    def _save_state(self):
        write_json(self.state_path, self._state)

    def _load_initial_catalog(self) -> dict:
        bundled = None
        path = self._bundled_registry_path()
        if path:
            try:
                bundled = validate_registry(read_json(path, {}))
            except (OSError, ValueError):
                bundled = None
        cached = None
        if self.cache_path.is_file():
            try:
                cached = validate_registry(read_json(self.cache_path, {}))
            except (OSError, ValueError):
                cached = None
        if bundled and cached:
            merged = {p["id"]: p for p in bundled["plugins"]}
            for p in cached["plugins"]:
                cur = merged.get(p["id"])
                if cur is None or compare_semver(p["version"], cur["version"]) >= 0:
                    merged[p["id"]] = p
            return {**bundled, "plugins": sorted(merged.values(), key=lambda x: x["id"])}
        return cached or bundled or {"schemaVersion": 1, "repository": REPO_SLUG, "plugins": []}

    def refresh_catalog(self, stop=None) -> dict:
        last_err = None
        for url in self._effective_registry_urls():
            try:
                sep = "&" if "?" in url else "?"
                raw = self._fetcher(f"{url}{sep}t={int(time.time())}", stop=stop)
                parsed = validate_registry(json.loads(raw.decode("utf-8")))
                self.catalog = parsed
                write_json(self.cache_path, parsed)
                return {"count": len(parsed["plugins"]), "source": url}
            except Cancelled:
                raise
            except Exception as err:
                last_err = err
        raise RuntimeError(f"无法刷新插件目录：{last_err or '网络不可用'}")

    def _download_verified_file(self, plugin_id: str, spec: dict, stop=None) -> bytes:
        rel = spec["path"]
        if not safe_plugin_id(plugin_id) or not safe_rel_path(rel):
            raise ValueError(f"插件文件路径非法：{rel}")
        expected_bytes = int(spec["bytes"])
        expected_sha = str(spec["sha256"]).lower()
        if expected_bytes <= 0 or expected_bytes > MAX_FILE_BYTES:
            raise ValueError(f"插件文件大小超出限制：{rel}")

        def verify(raw: bytes, source_label: str) -> bytes:
            if len(raw) != expected_bytes:
                raise ValueError(f"文件大小不匹配 ({source_label}: 期望 {expected_bytes}B, 实际 {len(raw)}B)")
            digest = hashlib.sha256(raw).hexdigest().lower()
            if digest != expected_sha:
                raise ValueError(f"SHA-256 校验失败：{rel}")
            return raw

        last_err = None
        for base in self._effective_file_bases():
            url = f"{base.rstrip('/')}/{quote(plugin_id)}/{quote(rel, safe='/')}"
            try:
                raw = self._fetcher(url, stop=stop)
                return verify(raw, url)
            except Cancelled:
                raise
            except Exception as err:
                last_err = err

        # Local source-checkout fallback (still enforces strict byte + SHA-256 verification)
        if self.local_plugins_dir:
            candidate = (self.local_plugins_dir / plugin_id / rel).resolve()
            root_resolved = self.local_plugins_dir.resolve()
            if root_resolved in candidate.parents and candidate.is_file():
                return verify(candidate.read_bytes(), str(candidate))

        raise RuntimeError(str(last_err or f"无法下载插件文件：{rel}"))

    def install(self, plugin_id: str, stop=None) -> dict:
        entry = next((p for p in self.catalog["plugins"] if p["id"] == plugin_id), None)
        if not entry:
            raise ValueError(f"目录中未找到插件：{plugin_id}")
        staging = self.root / f".staging-{plugin_id}-{uuid4().hex}"
        target = self.root / plugin_id
        staging.mkdir(parents=True, exist_ok=True)
        try:
            for spec in entry["files"]:
                raw = self._download_verified_file(plugin_id, spec, stop=stop)
                dest = staging / spec["path"]
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(raw)
            manifest = read_json(staging / "plugin.json", None)
            data_rel = entry.get("entry", {}).get("data", "data.json")
            data = read_json(staging / data_rel, None)
            if not isinstance(manifest, dict) or manifest.get("id") != plugin_id:
                raise ValueError("插件清单 plugin.json 无效或 ID 不匹配")
            if not isinstance(data, dict):
                raise ValueError("插件数据 data.json 无效")

            backup = None
            if target.exists():
                backup = self.root / f".backup-{plugin_id}-{uuid4().hex}"
                target.replace(backup)
            try:
                staging.replace(target)
            except Exception:
                if backup and backup.exists():
                    backup.replace(target)
                raise
            finally:
                if backup and backup.exists():
                    shutil.rmtree(backup, ignore_errors=True)

            prev = self._state["installed"].get(plugin_id) or {}
            record = {
                "id": plugin_id,
                "version": entry["version"],
                "enabled": bool(prev.get("enabled", True)),
                "installedAt": int(time.time()),
                "manifest": {**entry, **manifest},
            }
            self._state["installed"][plugin_id] = record
            self._save_state()
            return record
        finally:
            if staging.exists():
                shutil.rmtree(staging, ignore_errors=True)

    def export_bundle(self, plugin_id: str) -> dict:
        loaded = self.load_plugin(plugin_id)
        if loaded is None:
            local = self._state["installed"].get(plugin_id)
            pdir = self.root / plugin_id
            if not local or not (pdir / "plugin.json").is_file():
                raise ValueError("该插件尚未安装，无法导出离线包")
            manifest = {**(local.get("manifest") or {}), **read_json(pdir / "plugin.json", {})}
            data_rel = manifest.get("entry", {}).get("data", "data.json")
            data = read_json(pdir / data_rel, {}) if safe_rel_path(data_rel) else {}
        else:
            manifest, data = loaded
        canonical = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        digest = hashlib.sha256(canonical).hexdigest().lower()
        return {
            "format": BUNDLE_FORMAT,
            "exportedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "manifest": {
                "id": plugin_id,
                "name": manifest.get("name", plugin_id),
                "version": manifest.get("version", "1.0.0"),
                "category": manifest.get("category", "备考工具"),
                "author": manifest.get("author", "Verba Folio"),
                "tabTitle": manifest.get("tabTitle", manifest.get("name", plugin_id)),
                "tabDesc": manifest.get("tabDesc", ""),
                "description": manifest.get("description", ""),
                "view": manifest.get("view", "guide"),
                "tags": list(manifest.get("tags") or []),
                "guide": list(manifest.get("guide") or []),
                "totalBytes": len(canonical),
                "entry": {"data": "data.json"},
            },
            "data": data,
            "sha256": digest,
        }

    def import_bundle(self, raw) -> dict:
        if isinstance(raw, (bytes, bytearray)):
            if len(raw) > MAX_FILE_BYTES:
                raise ValueError("离线插件包体积超出 5 MiB 安全限制")
            parsed = json.loads(raw.decode("utf-8"))
        elif isinstance(raw, str):
            if len(raw.encode("utf-8")) > MAX_FILE_BYTES:
                raise ValueError("离线插件包体积超出 5 MiB 安全限制")
            parsed = json.loads(raw)
        elif isinstance(raw, dict):
            parsed = raw
        else:
            raise ValueError("离线插件包格式无效")
        if not isinstance(parsed, dict):
            raise ValueError("离线插件包格式无效")
        manifest = parsed.get("manifest")
        data = parsed.get("data")
        if not isinstance(manifest, dict) or not isinstance(data, dict):
            raise ValueError("离线包缺少有效的 manifest 或 data 字段")
        pid = str(manifest.get("id") or "")
        name = str(manifest.get("name") or "").strip()
        if not safe_plugin_id(pid) or not name:
            raise ValueError("插件清单 ID 或名称非法")
        view = str(manifest.get("view") or "guide")
        if view not in VALID_VIEWS:
            raise ValueError(f"不支持的插件声明式视图类型：{view}")
        expected_sha = str(parsed.get("sha256") or "").strip().lower()
        if expected_sha:
            if not _SHA_RE.match(expected_sha):
                raise ValueError("离线包 SHA-256 摘要格式无效")
            # Match either compact JSON (JS JSON.stringify / Python compact) or standard JSON
            compact = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
            spaced = json.dumps(data, ensure_ascii=False).encode("utf-8")
            digests = {
                hashlib.sha256(compact).hexdigest().lower(),
                hashlib.sha256(spaced).hexdigest().lower(),
            }
            if expected_sha not in digests:
                raise ValueError("离线包 SHA-256 校验失败，文件可能已损坏或被篡改")

        data_bytes = json.dumps(data, ensure_ascii=False, indent=2).encode("utf-8")
        if len(data_bytes) > MAX_FILE_BYTES:
            raise ValueError("插件数据超出 5 MiB 限制")
        clean_manifest = {
            "id": pid,
            "name": name,
            "version": str(manifest.get("version") or "1.0.0"),
            "category": str(manifest.get("category") or "备考工具"),
            "author": str(manifest.get("author") or "本地导入"),
            "tabTitle": str(manifest.get("tabTitle") or name).strip(),
            "tabDesc": str(manifest.get("tabDesc") or manifest.get("description") or ""),
            "description": str(manifest.get("description") or ""),
            "view": view,
            "tags": [str(t) for t in (manifest.get("tags") or [])],
            "guide": [str(g) for g in (manifest.get("guide") or [])],
            "totalBytes": len(data_bytes),
            "entry": {"data": "data.json"},
            "files": [],
        }

        staging = self.root / f".staging-{pid}-{uuid4().hex}"
        target = self.root / pid
        staging.mkdir(parents=True, exist_ok=True)
        try:
            write_json(staging / "plugin.json", clean_manifest)
            (staging / "data.json").write_bytes(data_bytes)
            backup = None
            if target.exists():
                backup = self.root / f".backup-{pid}-{uuid4().hex}"
                target.replace(backup)
            try:
                staging.replace(target)
            except Exception:
                if backup and backup.exists():
                    backup.replace(target)
                raise
            finally:
                if backup and backup.exists():
                    shutil.rmtree(backup, ignore_errors=True)
            prev = self._state["installed"].get(pid) or {}
            record = {
                "id": pid,
                "version": clean_manifest["version"],
                "enabled": bool(prev.get("enabled", True)),
                "installedAt": int(time.time()),
                "localImport": True,
                "manifest": clean_manifest,
            }
            self._state["installed"][pid] = record
            self._save_state()
            return record
        finally:
            if staging.exists():
                shutil.rmtree(staging, ignore_errors=True)

    def uninstall(self, plugin_id: str) -> bool:
        existed = plugin_id in self._state["installed"]
        self._state["installed"].pop(plugin_id, None)
        self._save_state()
        target = self.root / plugin_id
        if target.exists():
            shutil.rmtree(target, ignore_errors=True)
        return existed

    def set_enabled(self, plugin_id: str, enabled: bool) -> bool:
        rec = self._state["installed"].get(plugin_id)
        if not rec:
            return False
        rec["enabled"] = bool(enabled)
        self._save_state()
        return True

    def upgrade_all(self, stop=None) -> int:
        updated = 0
        for row in self.list_plugins():
            if row["hasUpdate"]:
                self.install(row["id"], stop=stop)
                updated += 1
        return updated

    def list_plugins(self) -> list[dict]:
        seen = set()
        rows = []
        for entry in self.catalog.get("plugins", []):
            pid = entry["id"]
            seen.add(pid)
            local = self._state["installed"].get(pid)
            installed_ok = bool(local and (self.root / pid / "plugin.json").is_file())
            rows.append({
                **entry,
                "installed": installed_ok,
                "enabled": bool(installed_ok and local.get("enabled", True)),
                "installedVersion": local.get("version", "") if installed_ok else "",
                "hasUpdate": bool(installed_ok and compare_semver(entry["version"], local.get("version", "0.0.0")) > 0),
            })
        for pid, local in self._state["installed"].items():
            if pid in seen or not (self.root / pid / "plugin.json").is_file():
                continue
            m = local.get("manifest") or {}
            rows.append({
                **m,
                "id": pid,
                "name": m.get("name", pid),
                "version": local.get("version", "1.0.0"),
                "category": m.get("category", "备考工具"),
                "tabTitle": m.get("tabTitle", m.get("name", pid)),
                "tabDesc": m.get("tabDesc", ""),
                "description": m.get("description", ""),
                "view": m.get("view", "guide"),
                "tags": m.get("tags", []),
                "guide": m.get("guide", []),
                "totalBytes": m.get("totalBytes", 0),
                "files": m.get("files", []),
                "installed": True,
                "enabled": bool(local.get("enabled", True)),
                "installedVersion": local.get("version", "1.0.0"),
                "hasUpdate": False,
            })
        return rows

    def enabled_plugins(self) -> list[dict]:
        return [p for p in self.list_plugins() if p["installed"] and p["enabled"]]

    def load_plugin(self, plugin_id: str) -> tuple[dict, dict] | None:
        local = self._state["installed"].get(plugin_id)
        if not local or not local.get("enabled", True):
            return None
        pdir = self.root / plugin_id
        manifest_path = pdir / "plugin.json"
        if not manifest_path.is_file():
            return None
        manifest = {**(local.get("manifest") or {}), **read_json(manifest_path, {})}
        data_rel = manifest.get("entry", {}).get("data", "data.json")
        if not safe_rel_path(data_rel):
            return None
        data_path = pdir / data_rel
        if not data_path.is_file():
            return None
        return manifest, read_json(data_path, {})

    def is_module_enabled(self, module_id: str) -> bool:
        return module_id not in self._state["hidden_modules"]

    def set_module_enabled(self, module_id: str, enabled: bool):
        hidden = set(self._state["hidden_modules"])
        if enabled:
            hidden.discard(module_id)
        else:
            hidden.add(module_id)
        self._state["hidden_modules"] = sorted(hidden)
        self._save_state()

    def set_minimal_mode(self, minimal: bool):
        self._state["hidden_modules"] = [m[0] for m in OPTIONAL_MODULES] if minimal else []
        self._save_state()

    def is_minimal_mode(self) -> bool:
        hidden = set(self._state["hidden_modules"])
        return all(m[0] in hidden for m in OPTIONAL_MODULES)

    def planner_check(self, key: str) -> bool:
        return bool(self._state.get("planner_checks", {}).get(key))

    def set_planner_check(self, key: str, checked: bool):
        self._state.setdefault("planner_checks", {})[key] = bool(checked)
        self._save_state()


def show_plugin_guide(parent, item: dict, manager: PluginManager | None = None):
    dialog = QDialog(parent)
    dialog.setWindowTitle(f"插件指南 · {item.get('name', '')}")
    dialog.setMinimumWidth(460)
    layout = QVBoxLayout(dialog)
    layout.setContentsMargins(20, 18, 20, 18)
    layout.setSpacing(10)
    layout.addWidget(label(f"{item.get('category', '')} · v{item.get('version', '1.0.0')} · {format_bytes(item.get('totalBytes', 0))}", "Muted"))
    layout.addWidget(label(item.get("name", ""), "Heading"))
    layout.addWidget(label(item.get("description", ""), "Muted"))
    layout.addWidget(divider())
    layout.addWidget(label("使用步骤", "Subhead"))
    steps = item.get("guide") or ["安装并启用后，可在左侧「扩展插件」导航直接打开使用。"]
    for idx, step in enumerate(steps, 1):
        layout.addWidget(label(f"{idx}. {step}"))
    files = item.get("files") or []
    if files:
        layout.addWidget(divider())
        layout.addWidget(label("SHA-256 校验文件清单", "Muted"))
        for f in files:
            layout.addWidget(label(f"• {f['path']} ({format_bytes(f['bytes'])}) · {str(f['sha256'])[:12]}…", "Muted"))
    actions = [None]
    pid = item.get("id", "")
    if manager is not None and pid and (manager.root / pid / "plugin.json").is_file():
        def do_export():
            ver = item.get("installedVersion") or item.get("version") or "1.0.0"
            path, _ = QFileDialog.getSaveFileName(dialog, "导出离线插件包", f"{pid}-v{ver}.vfplugin.json", "Verba Plugin (*.vfplugin.json *.json)")
            if not path:
                return
            try:
                bundle = manager.export_bundle(pid)
                Path(path).write_text(json.dumps(bundle, ensure_ascii=False, indent=2), encoding="utf-8")
                QMessageBox.information(dialog, "导出成功", f"已将「{item.get('name', pid)}」导出为离线插件包。")
            except Exception as err:
                QMessageBox.warning(dialog, "导出失败", str(err))
        actions.insert(0, button("导出离线包", do_export, "Secondary"))
    actions.append(button("关闭", dialog.accept, "Primary"))
    layout.addLayout(toolbar(*actions))
    dialog.exec()
    dialog.deleteLater()


class PluginsPage(QWidget):
    def __init__(self, window):
        super().__init__()
        self.window = window
        self.manager: PluginManager = window.plugins
        self._busy_ids: set[str] = set()
        self._refreshing = False
        self._jobs: list[Job] = []

        shell = QVBoxLayout(self)
        shell.setContentsMargins(0, 0, 0, 0)
        self.scroller, self.body = scroll_body()
        shell.addWidget(self.scroller)

        self.upgrade_all_btn = button("全部升级", self._upgrade_all, "Primary")
        self.refresh_btn = button("刷新目录", self._refresh_catalog, "Secondary")
        self.body.addLayout(toolbar(label("插件中心", "Title"), None, self.upgrade_all_btn, self.refresh_btn))
        self.subtitle = label(
            "核心软件保持轻量，官方英语学习插件均按需从 GitHub 下载并经 SHA-256 校验，可随时启用、停用或卸载。",
            "Muted",
        )
        self.body.addWidget(self.subtitle)

        metrics_row, self.metric_values = metric_strip(("官方扩展库", "已按需安装", "已挂载启用", "待升级更新"))
        self.body.addLayout(metrics_row)

        filter_card, filter_layout = box("Card", 16, 10)
        self.search = QLineEdit(placeholderText="搜索插件名称、学习场景或标签（如 词根 / 作文 / 估分）")
        self.search.setAccessibleName("搜索插件")
        self.category = ChoiceBox()
        self.category.setAccessibleName("插件分类")
        self.category.addItem("全部分类", "全部")
        self.category.addItem("已安装", "已安装")
        for cat in CATEGORY_ORDER:
            self.category.addItem(cat, cat)
        self.hit_label = label("", "Muted")
        self.hit_label.setWordWrap(False)
        row = toolbar(self.search, self.category, self.hit_label)
        row.setStretch(0, 1)
        filter_layout.addLayout(row)
        self.body.addWidget(filter_card)

        self.cards_host = QVBoxLayout()
        self.cards_host.setContentsMargins(0, 0, 0, 0)
        self.cards_host.setSpacing(12)
        self.body.addLayout(self.cards_host)

        # Custom mirror & offline bundle import card
        src_card, src_layout = box("Card", 18, 10)
        src_layout.addLayout(toolbar(
            label("插件镜像源与离线导入", "Heading"),
            None,
            button("导入离线插件包", self._import_bundle, "Secondary"),
        ))
        src_layout.addWidget(label("默认走 GitHub Raw → jsDelivr 自动回退；可按需配置自定义 HTTPS 镜像，或导入 .vfplugin.json 离线包。", "Muted"))
        self.mirror_input = QLineEdit(placeholderText="https://your-mirror.example.com/plugins（留空恢复默认源）")
        self.mirror_input.setAccessibleName("插件镜像地址")
        self.mirror_input.setText(self.manager.mirror_base())
        mirror_row = toolbar(
            self.mirror_input,
            button("保存镜像", self._save_mirror, "Secondary"),
            button("恢复默认", self._clear_mirror, "Quiet"),
        )
        mirror_row.setStretch(0, 1)
        src_layout.addLayout(mirror_row)
        self.body.addWidget(src_card)

        # Built-in minimalist module switch card
        mod_card, mod_layout = box("Card", 18, 10)
        self.minimal_btn = button("切换精简基础版", lambda: self._set_minimal(True), "Secondary")
        self.full_btn = button("开启全部内置模块", lambda: self._set_minimal(False), "Secondary")
        mod_layout.addLayout(toolbar(label("内置功能模块（精简模式）", "Heading"), None, self.minimal_btn, self.full_btn))
        mod_layout.addWidget(label("只用背词和刷真题？可隐藏非核心栏目，让左侧导航更聚焦。", "Muted"))
        self.module_checks: dict[str, QCheckBox] = {}
        for mod_id, title, desc in OPTIONAL_MODULES:
            cb = QCheckBox(f"{title} — {desc}")
            cb.toggled.connect(lambda checked, mid=mod_id: self._toggle_module(mid, checked))
            self.module_checks[mod_id] = cb
            mod_layout.addWidget(cb)
        self.body.addWidget(mod_card)
        self.body.addStretch(1)

        self.search.textChanged.connect(lambda _: self._rebuild_cards())
        self.category.currentIndexChanged.connect(lambda _: self._rebuild_cards())

    def _clear_layout(self, layout):
        while layout.count():
            item = layout.takeAt(0)
            w = item.widget()
            if w is not None:
                w.deleteLater()
            elif item.layout() is not None:
                self._clear_layout(item.layout())

    def refresh(self):
        rows = self.manager.list_plugins()
        installed = sum(1 for r in rows if r["installed"])
        enabled = sum(1 for r in rows if r["enabled"])
        updates = sum(1 for r in rows if r["hasUpdate"])
        self.upgrade_all_btn.setVisible(updates > 0)
        self.upgrade_all_btn.setText(f"全部升级 ({updates})")
        self.refresh_btn.setEnabled(not self._refreshing)
        self.refresh_btn.setText("正在刷新…" if self._refreshing else "刷新目录")

        for lbl, val in zip(self.metric_values, (len(rows), installed, enabled, updates)):
            lbl.setText(str(val))

        for mod_id, cb in self.module_checks.items():
            cb.blockSignals(True)
            cb.setChecked(self.manager.is_module_enabled(mod_id))
            cb.blockSignals(False)

        self.mirror_input.setText(self.manager.mirror_base())
        self._rebuild_cards(rows)

    def _rebuild_cards(self, rows=None):
        rows = rows if rows is not None else self.manager.list_plugins()
        cat = self.category.currentData() or "全部"
        q = self.search.text().strip().casefold()
        filtered = []
        for item in rows:
            if cat == "已安装" and not item["installed"]:
                continue
            if cat not in ("全部", "已安装") and item["category"] != cat:
                continue
            if q:
                hay = f"{item['name']} {item['tabTitle']} {item['category']} {item['description']} {' '.join(item.get('tags') or [])}".casefold()
                if q not in hay:
                    continue
            filtered.append(item)

        self.hit_label.setText(f"显示 {len(filtered)} / {len(rows)} 款")
        self._clear_layout(self.cards_host)
        if not filtered:
            empty_card, empty_layout = box("Card", 18, 6)
            empty_layout.addWidget(label("没有找到符合条件的插件，请调整搜索词或切换分类。", "Muted"))
            self.cards_host.addWidget(empty_card)
            return

        for item in filtered:
            pid = item["id"]
            busy = pid in self._busy_ids
            card, layout = box("Card", 16, 8)
            status = (
                "下载校验中…" if busy
                else f"可升级 v{item['version']}" if item["hasUpdate"]
                else ("已启用" if item["enabled"] else "已停用") if item["installed"]
                else "未安装"
            )
            meta = f"{item['category']} · v{item['installedVersion'] or item['version']} · {format_bytes(item['totalBytes'])}"
            layout.addLayout(toolbar(label(meta, "Muted"), None, label(status, "Accent" if item["enabled"] or item["hasUpdate"] else "Muted")))
            layout.addWidget(label(item["name"], "Subhead"))
            layout.addWidget(label(item["description"], "Muted"))
            if item.get("tags"):
                layout.addWidget(label("  ".join(f"#{t}" for t in item["tags"][:4]), "Muted"))

            actions = [button("指南", lambda row=item: show_plugin_guide(self, row, self.manager), "Quiet")]
            if not item["installed"]:
                inst_btn = button("安装中…" if busy else "下载安装", lambda p=pid: self._install(p), "Primary")
                inst_btn.setEnabled(not busy)
                actions.append(inst_btn)
            else:
                if item["enabled"]:
                    actions.append(button("打开使用", lambda p=pid: self.window.go(f"plugin:{p}"), "Primary"))
                if item["hasUpdate"]:
                    up_btn = button("升级中…" if busy else "升级", lambda p=pid: self._install(p), "Secondary")
                    up_btn.setEnabled(not busy)
                    actions.append(up_btn)
                actions.append(button("停用" if item["enabled"] else "启用", lambda p=pid, on=not item["enabled"]: self._toggle_plugin(p, on), "Secondary"))
                actions.append(button("卸载", lambda p=pid, nm=item["name"]: self._uninstall(p, nm), "Quiet"))
            actions.append(None)
            layout.addLayout(toolbar(*actions))
            self.cards_host.addWidget(card)

    def _run_async(self, work, on_ok, on_err):
        job = Job(work)
        self._jobs.append(job)

        def done(value):
            if job in self._jobs:
                self._jobs.remove(job)
            if not getattr(self.window, "cloud_closing", False):
                on_ok(value)

        def failed(msg):
            if job in self._jobs:
                self._jobs.remove(job)
            if not getattr(self.window, "cloud_closing", False):
                on_err(msg)

        job.signals.succeeded.connect(done, Qt.ConnectionType.QueuedConnection)
        job.signals.failed.connect(failed, Qt.ConnectionType.QueuedConnection)
        QThreadPool.globalInstance().start(job)

    def cancel_jobs(self):
        for job in list(self._jobs):
            job.stop.set()

    def _refresh_catalog(self):
        if self._refreshing:
            return
        self._refreshing = True
        self.refresh()

        def ok(res):
            self._refreshing = False
            self.window.status.setText(f"插件目录已更新（共 {res['count']} 款）")
            self.refresh()

        def err(msg):
            self._refreshing = False
            self.refresh()
            QMessageBox.warning(self, "刷新插件目录", msg)

        self._run_async(lambda _p, stop: self.manager.refresh_catalog(stop=stop), ok, err)

    def _install(self, plugin_id: str):
        if plugin_id in self._busy_ids:
            return
        self._busy_ids.add(plugin_id)
        self.refresh()

        def ok(rec):
            self._busy_ids.discard(plugin_id)
            self.window.rebuild_plugin_navigation()
            title = rec.get("manifest", {}).get("tabTitle") or plugin_id
            self.window.status.setText(f"已安装并启用插件「{title}」")
            self.refresh()

        def err(msg):
            self._busy_ids.discard(plugin_id)
            self.refresh()
            QMessageBox.warning(self, "安装插件", msg)

        self._run_async(lambda _p, stop: self.manager.install(plugin_id, stop=stop), ok, err)

    def _upgrade_all(self):
        self.upgrade_all_btn.setEnabled(False)

        def ok(count):
            self.window.rebuild_plugin_navigation()
            self.window.status.setText(f"已完成 {count} 款插件升级")
            self.refresh()

        def err(msg):
            self.refresh()
            QMessageBox.warning(self, "升级插件", msg)

        self._run_async(lambda _p, stop: self.manager.upgrade_all(stop=stop), ok, err)

    def _toggle_plugin(self, plugin_id: str, enabled: bool):
        self.manager.set_enabled(plugin_id, enabled)
        self.window.rebuild_plugin_navigation()
        self.refresh()

    def _uninstall(self, plugin_id: str, name: str):
        if not choose(self, f"确定卸载插件「{name}」？本地插件缓存将被清理。", "插件中心"):
            return
        self.manager.uninstall(plugin_id)
        self.window.rebuild_plugin_navigation()
        self.window.status.setText(f"已卸载插件「{name}」")
        self.refresh()

    def _save_mirror(self):
        try:
            saved = self.manager.set_mirror_base(self.mirror_input.text())
            self.window.status.setText(f"已设置插件镜像：{saved}" if saved else "已恢复官方默认插件源")
            self.refresh()
        except ValueError as err:
            QMessageBox.warning(self, "插件镜像地址", str(err))

    def _clear_mirror(self):
        self.manager.set_mirror_base("")
        self.mirror_input.setText("")
        self.window.status.setText("已恢复官方默认插件源")

    def _import_bundle(self):
        path, _ = QFileDialog.getOpenFileName(self, "选择离线插件包", "", "Verba Plugin (*.vfplugin.json *.json)")
        if not path:
            return
        try:
            rec = self.manager.import_bundle(Path(path).read_bytes())
            self.window.rebuild_plugin_navigation()
            title = rec.get("manifest", {}).get("tabTitle") or rec["id"]
            self.window.status.setText(f"已离线导入并启用插件「{title}」")
            self.refresh()
        except Exception as err:
            QMessageBox.warning(self, "离线导入失败", str(err))

    def _toggle_module(self, module_id: str, enabled: bool):
        self.manager.set_module_enabled(module_id, enabled)
        self.window.apply_module_visibility()

    def _set_minimal(self, minimal: bool):
        self.manager.set_minimal_mode(minimal)
        self.window.apply_module_visibility()
        self.refresh()
        self.window.status.setText("已切换精简基础版" if minimal else "已开启全部内置模块")


class PluginWorkspace(QWidget):
    """100% pure Qt Widgets renderer for all 5 declarative plugin views."""

    def __init__(self, window, plugin_id: str, manifest: dict, data: dict):
        super().__init__()
        self.window = window
        self.plugin_id = plugin_id
        self.manifest = manifest
        self.data = data
        self.manager: PluginManager = window.plugins

        shell = QVBoxLayout(self)
        shell.setContentsMargins(0, 0, 0, 0)
        scroller, self.body = scroll_body()
        shell.addWidget(scroller)

        meta = f"{manifest.get('category', '扩展插件')} · v{manifest.get('version', '1.0.0')}"
        self.body.addWidget(label(meta, "Muted"))
        self.body.addLayout(toolbar(
            label(manifest.get("name", plugin_id), "Title"),
            None,
            button("使用指南", lambda: show_plugin_guide(self, manifest, self.manager), "Quiet"),
            button("← 插件中心", lambda: self.window.go("plugins"), "Secondary"),
        ))
        sub = data.get("subtitle") or manifest.get("tabDesc") or ""
        if sub:
            self.body.addWidget(label(sub, "Muted"))

        view = manifest.get("view", "guide")
        if view == "lexicon":
            self._build_lexicon()
        elif view == "grammar":
            self._build_grammar()
        elif view == "planner":
            self._build_planner()
        elif view == "calculator":
            self._build_calculator()
        else:
            self._build_guide()
        self.body.addStretch(1)

    def _clear_layout(self, layout):
        while layout.count():
            item = layout.takeAt(0)
            w = item.widget()
            if w is not None:
                w.deleteLater()
            elif item.layout() is not None:
                self._clear_layout(item.layout())

    def _collect_word(self, term: str, meaning: str):
        clean = str(term or "").split("/")[0].split("·")[0].split("(")[0].strip()
        if not clean:
            return
        added = self.window.commit_agent_words([{
            "term": clean,
            "meaning": str(meaning or "插件收藏词条")[:180],
            "tags": [self.manifest.get("tabTitle") or self.plugin_id],
        }])
        self.window.status.setText(f"已收入词本：{clean}" if added else f"已在词本中：{clean}")

    def _collect_batch(self, items: list[dict]):
        entries = []
        tag = self.manifest.get("tabTitle") or self.plugin_id
        for item in items[:40]:
            clean = str(item.get("collectTerm") or item.get("term") or "").split("/")[0].split("·")[0].split("(")[0].strip()
            if not clean:
                continue
            entries.append({
                "term": clean,
                "meaning": str(item.get("meaning") or item.get("detail") or "插件收藏词条")[:180],
                "tags": [tag],
            })
        if not entries:
            return
        added = self.window.commit_agent_words(entries)
        self.window.status.setText(f"已批量收入 {added} 个新词条到词本" if added else f"本组 {len(entries)} 个词条均已在词本中")
        self._draw_lexicon()

    def _handoff_to_studio(self, title: str, prompt: str, starter_draft: str = "", kind: str = "writing"):
        if hasattr(self.window, "handoff_to_studio"):
            self.window.handoff_to_studio(title, prompt, starter_draft, kind)
        else:
            if not self.manager.is_module_enabled("studio"):
                self.manager.set_module_enabled("studio", True)
                self.window.apply_module_visibility()
            self.window.go("studio")
            studio = getattr(self.window, "studio", None)
            if studio is not None and hasattr(studio, "start"):
                studio.start({
                    "title": title[:80],
                    "prompt": prompt[:2000],
                    "customPrompt": prompt[:2000],
                    "initialDraft": starter_draft[:4000],
                    "uid": f"plugin-{uuid4()}",
                    "paper_key": "custom",
                    "type": "translation" if kind == "translation" else "writing",
                    "taskType": "translation" if kind == "translation" else "writing",
                    "exam": getattr(self.window, "exam", "cet6") or "cet6",
                })
            self.window.status.setText(f"已将「{title}」发送到写译工坊")

    # ---- View 1: Lexicon (browse + 1-click collect + 4-choice quiz) ----
    def _build_lexicon(self):
        items = list(self.data.get("items") or [])
        groups = ["全部"] + list(dict.fromkeys(i.get("group", "") for i in items if i.get("group")))
        self._lex_quiz = None

        bar_card, bar = box("Card", 16, 10)
        self._lex_search = QLineEdit(placeholderText="搜索词条、释义、派生词或例句…")
        self._lex_group = ChoiceBox()
        for g in groups:
            self._lex_group.addItem(g, g)
        self._lex_batch_btn = button("一键收入本组", lambda: self._collect_batch(self._lex_filtered), "Secondary")
        self._lex_quiz_btn = button("快速自测", self._start_lex_quiz, "Primary")
        self._lex_quiz_btn.setEnabled(len(items) >= 4)
        self._lex_count = label("", "Muted")
        self._lex_count.setWordWrap(False)
        row = toolbar(self._lex_search, self._lex_group, self._lex_count, self._lex_batch_btn, self._lex_quiz_btn)
        row.setStretch(0, 1)
        bar.addLayout(row)
        self.body.addWidget(bar_card)

        self._lex_host = QVBoxLayout()
        self._lex_host.setSpacing(10)
        self.body.addLayout(self._lex_host)
        self._lex_items = items
        self._lex_filtered = items

        self._lex_search.textChanged.connect(lambda _: self._draw_lexicon())
        self._lex_group.currentIndexChanged.connect(lambda _: self._draw_lexicon())
        self._draw_lexicon()

    def _start_lex_quiz(self):
        group = self._lex_group.currentData() or "全部"
        pool = [i for i in self._lex_items if group == "全部" or i.get("group") == group]
        if len(pool) < 4:
            pool = list(self._lex_items)
        random.shuffle(pool)
        questions = []
        for item in pool[:min(10, len(pool))]:
            distractors = [x["meaning"] for x in self._lex_items if x is not item and x.get("meaning") != item.get("meaning")]
            random.shuffle(distractors)
            opts = [item["meaning"]] + distractors[:3]
            random.shuffle(opts)
            questions.append({"item": item, "options": opts, "chosen": None})
        self._lex_quiz = {"questions": questions, "index": 0, "correct": 0}
        self._draw_lexicon()

    def _draw_lexicon(self):
        self._clear_layout(self._lex_host)
        if self._lex_quiz is not None:
            quiz = self._lex_quiz
            qs = quiz["questions"]
            idx = quiz["index"]
            card, lay = box("Card", 18, 12)
            if idx >= len(qs):
                lay.addWidget(label("本轮速测完成", "Heading"))
                lay.addWidget(label(f"成绩：{quiz['correct']} / {len(qs)}（正确率 {round(quiz['correct'] / max(1, len(qs)) * 100)}%）", "Title"))
                lay.addLayout(toolbar(
                    button("再来一轮", self._start_lex_quiz, "Primary"),
                    button("返回列表", self._exit_lex_quiz, "Secondary"),
                    None,
                ))
            else:
                q = qs[idx]
                item = q["item"]
                lay.addLayout(toolbar(label(item.get("group", "自测"), "Muted"), None, label(f"第 {idx + 1} / {len(qs)} 题 · 已对 {quiz['correct']}", "Muted")))
                lay.addWidget(label(item.get("term", ""), "Title"))
                for opt in q["options"]:
                    style = "Secondary"
                    if q["chosen"] is not None:
                        if opt == item["meaning"]:
                            style = "Primary"
                    btn = button(opt, lambda o=opt: self._answer_lex_quiz(o), style)
                    btn.setEnabled(q["chosen"] is None)
                    lay.addWidget(btn)
                if q["chosen"] is not None:
                    verdict = "回答正确" if q["chosen"] == item["meaning"] else f"正确答案：{item['meaning']}"
                    lay.addWidget(label(verdict, "Accent" if q["chosen"] == item["meaning"] else "Heading"))
                    if item.get("detail"):
                        lay.addWidget(label(item["detail"], "Muted"))
                    if item.get("example"):
                        lay.addWidget(label(item["example"], "Muted"))
                    next_text = "下一题" if idx + 1 < len(qs) else "查看成绩"
                    target = item.get("collectTerm") or item.get("term")
                    lay.addLayout(toolbar(
                        button(next_text, self._next_lex_quiz, "Primary"),
                        button("收入词本", lambda t=target, m=item.get("meaning", ""): self._collect_word(t, m), "Secondary"),
                        None,
                        button("退出自测", self._exit_lex_quiz, "Quiet"),
                    ))
                else:
                    lay.addLayout(toolbar(None, button("退出自测", self._exit_lex_quiz, "Quiet")))
            self._lex_host.addWidget(card)
            return

        group = self._lex_group.currentData() or "全部"
        q = self._lex_search.text().strip().casefold()
        filtered = []
        for item in self._lex_items:
            if group != "全部" and item.get("group") != group:
                continue
            if q and q not in f"{item.get('term', '')} {item.get('meaning', '')} {item.get('detail', '')} {item.get('example', '')}".casefold():
                continue
            filtered.append(item)
        self._lex_filtered = filtered
        self._lex_batch_btn.setEnabled(bool(filtered))
        self._lex_count.setText(f"共 {len(filtered)} 条")
        if not filtered:
            card, lay = box("Card", 16, 6)
            lay.addWidget(label("没有匹配的词条。", "Muted"))
            self._lex_host.addWidget(card)
            return
        for item in filtered:
            card, lay = box("Card", 14, 6)
            target = (item.get("collectTerm") or item.get("term") or "").split("/")[0].split("·")[0].strip()
            collected = target.casefold() in self.window.book.items
            col_btn = button("已在词本" if collected else "收入词本",
                             lambda t=target, m=item.get("meaning", ""): (self._collect_word(t, m), self._draw_lexicon()),
                             "Quiet" if collected else "Secondary")
            lay.addLayout(toolbar(label(f"[{item.get('group', '')}]  {item.get('term', '')}", "Subhead"), None, col_btn))
            lay.addWidget(label(item.get("meaning", "")))
            if item.get("detail"):
                lay.addWidget(label(item["detail"], "Muted"))
            if item.get("example"):
                lay.addWidget(label(f"例句：{item['example']}", "Muted"))
            self._lex_host.addWidget(card)

    def _answer_lex_quiz(self, chosen: str):
        q = self._lex_quiz["questions"][self._lex_quiz["index"]]
        q["chosen"] = chosen
        if chosen == q["item"]["meaning"]:
            self._lex_quiz["correct"] += 1
        self._draw_lexicon()

    def _next_lex_quiz(self):
        self._lex_quiz["index"] += 1
        self._draw_lexicon()

    def _exit_lex_quiz(self):
        self._lex_quiz = None
        self._draw_lexicon()

    # ---- View 2: Guide (templates / reading strategies + 1-click copy) ----
    def _build_guide(self):
        sections = list(self.data.get("sections") or [])
        groups = ["全部"] + list(dict.fromkeys(s.get("group", "") for s in sections if s.get("group")))
        bar_card, bar = box("Card", 16, 10)
        self._gd_search = QLineEdit(placeholderText="搜索模板、解题策略或关键词…")
        self._gd_group = ChoiceBox()
        for g in groups:
            self._gd_group.addItem(g, g)
        self._gd_count = label("", "Muted")
        self._gd_count.setWordWrap(False)
        row = toolbar(self._gd_search, self._gd_group, self._gd_count)
        row.setStretch(0, 1)
        bar.addLayout(row)
        self.body.addWidget(bar_card)

        self._gd_host = QVBoxLayout()
        self._gd_host.setSpacing(12)
        self.body.addLayout(self._gd_host)
        self._gd_sections = sections
        self._gd_search.textChanged.connect(lambda _: self._draw_guide())
        self._gd_group.currentIndexChanged.connect(lambda _: self._draw_guide())
        self._draw_guide()

    def _draw_guide(self):
        self._clear_layout(self._gd_host)
        group = self._gd_group.currentData() or "全部"
        q = self._gd_search.text().strip().casefold()
        filtered = []
        for s in self._gd_sections:
            if group != "全部" and s.get("group") != group:
                continue
            if q and q not in f"{s.get('title', '')} {s.get('summary', '')} {' '.join(s.get('points') or [])}".casefold():
                continue
            filtered.append(s)
        self._gd_count.setText(f"共 {len(filtered)} 篇")
        is_trans = "translat" in self.plugin_id.lower() or "翻译" in str(self.manifest.get("name", ""))
        for s in filtered:
            card, lay = box("Card", 16, 8)
            badge = f"{s.get('group', '')} · {s.get('badge', '')}".strip(" ·")
            pts = s.get("points") or []
            copy_text = f"{s.get('title', '')}\n{s.get('summary', '')}\n\n" + "\n".join(pts)
            prompt_text = f"{s.get('title', '')}\n{s.get('summary', '')}\n\n参考要点：\n" + "\n".join(f"{i+1}. {p}" for i, p in enumerate(pts))
            starter = "\n\n".join(pts)
            lay.addLayout(toolbar(
                label(badge, "Muted"),
                None,
                button("发送到写译工坊", lambda ti=s.get("title", ""), pr=prompt_text, st=starter, k=("translation" if is_trans else "writing"): self._handoff_to_studio(ti, pr, st, k), "Primary"),
                button("复制内容", lambda t=copy_text: self._copy(t), "Secondary"),
            ))
            lay.addWidget(label(s.get("title", ""), "Subhead"))
            if s.get("summary"):
                lay.addWidget(label(s["summary"], "Muted"))
            for pt in s.get("points") or []:
                lay.addWidget(label(f"• {pt}"))
            self._gd_host.addWidget(card)

    def _copy(self, text: str):
        QApplication.clipboard().setText(text)
        self.window.status.setText("已复制到剪贴板")

    # ---- View 3: Grammar Clinic (interactive local dissector + 12 patterns) ----
    def _build_grammar(self):
        lab, lay = box("Card", 18, 10)
        lay.addWidget(label("长难句本地拆解实验室（蓝色=逻辑信号词 · 绿色=从句引导词 · 灰框=插入隔断）", "Subhead"))
        self._gr_input = QPlainTextEdit()
        self._gr_input.setPlainText(self.data.get("sampleSentence", ""))
        self._gr_input.setMaximumHeight(110)
        lay.addWidget(self._gr_input)
        self._gr_meta = label("", "Muted")
        lay.addLayout(toolbar(
            self._gr_meta,
            None,
            button("清空", lambda: self._gr_input.setPlainText(""), "Quiet"),
            button("复制拆解笔记", self._copy_grammar_notes, "Secondary"),
            button("去写译工坊仿写", self._handoff_grammar, "Secondary"),
            button("立即拆解", self._run_grammar, "Primary"),
        ))
        self._gr_output = QTextEdit()
        self._gr_output.setReadOnly(True)
        self._gr_output.setMinimumHeight(92)
        self._gr_output.setMaximumHeight(150)
        lay.addWidget(self._gr_output)
        self._gr_advice = label("", "Muted")
        lay.addWidget(self._gr_advice)
        self.body.addWidget(lab)

        self._gr_input.textChanged.connect(self._run_grammar)
        self._run_grammar()

        for pat in self.data.get("patterns") or []:
            card, play = box("Card", 16, 7)
            play.addLayout(toolbar(
                label(f"[{pat.get('group', '')}]  {pat.get('name', '')}", "Subhead"),
                None,
                button("载入实验室", lambda ex=pat.get("example", ""): self._gr_input.setPlainText(ex), "Secondary"),
            ))
            play.addWidget(label(f"公式：{pat.get('formula', '')}", "Muted"))
            play.addWidget(label(pat.get("tip", "")))
            play.addWidget(label(f"例句：{pat.get('example', '')}", "Muted"))
            play.addWidget(label(pat.get("breakdown", ""), "Muted"))
            self.body.addWidget(card)

    def _run_grammar(self):
        tokens, stats, advice = analyze_sentence(self._gr_input.toPlainText())
        self._gr_meta.setText(f"词数 {stats['words']} · 逻辑词 {stats['logic']} · 从句引导 {stats['clauses']} · 插入语 {stats['inserts']}")
        dark = bool(QApplication.instance().property("cetDarkTheme"))
        colors = theme_colors(dark)
        doc = self._gr_output.document()
        doc.clear()
        cursor = QTextCursor(doc)

        plain_fmt = QTextCharFormat()
        plain_fmt.setForeground(QColor(colors["ink"]))

        logic_fmt = QTextCharFormat()
        logic_fmt.setForeground(QColor(colors["accent"]))
        logic_fmt.setBackground(QColor(colors["selected"]))
        logic_fmt.setFontWeight(QFont.Weight.Bold)

        clause_fmt = QTextCharFormat()
        clause_fmt.setForeground(QColor("#126944" if not dark else "#6ee7b7"))
        clause_fmt.setBackground(QColor("#e4f4ec" if not dark else "#17332a"))
        clause_fmt.setFontWeight(QFont.Weight.Bold)

        insert_fmt = QTextCharFormat()
        insert_fmt.setForeground(QColor(colors["mute"]))
        insert_fmt.setBackground(QColor(colors["hover"]))
        insert_fmt.setFontItalic(True)

        fmt_map = {"plain": plain_fmt, "logic": logic_fmt, "clause": clause_fmt, "insert": insert_fmt}
        for kind, text in tokens:
            cursor.insertText(text, fmt_map.get(kind, plain_fmt))
        self._gr_advice.setText("\n".join(f"• {a}" for a in advice))

    def _copy_grammar_notes(self):
        text = self._gr_input.toPlainText().strip()
        if not text:
            self.window.status.setText("请先输入英文句子")
            return
        _, stats, advice = analyze_sentence(text)
        note = f"原句：{text}\n统计：词数 {stats['words']} · 逻辑词 {stats['logic']} · 从句引导 {stats['clauses']} · 插入语 {stats['inserts']}\n建议：\n" + "\n".join(f"- {a}" for a in advice)
        self._copy(note)

    def _handoff_grammar(self):
        text = self._gr_input.toPlainText().strip()
        if not text:
            self.window.status.setText("请先输入或载入一个长难句")
            return
        _, _, advice = analyze_sentence(text)
        self._handoff_to_studio("长难句仿写练习", f"参考原句：\n{text}\n\n拆解提示：\n" + "\n".join(advice), "", "writing")

    # ---- View 4: Exam Planner ----
    def _build_planner(self):
        exams = self.data.get("exams") or {}
        self._pl_exams = exams
        self._pl_phases = list(self.data.get("phases") or [])

        ctrl, lay = box("Card", 16, 10)
        self._pl_exam = ChoiceBox()
        for key, info in exams.items():
            self._pl_exam.addItem(info.get("name", key), key)
        idx = self._pl_exam.findData(self.window.exam)
        if idx >= 0:
            self._pl_exam.setCurrentIndex(idx)

        self._pl_days = QSpinBox()
        self._pl_days.setRange(7, 365)
        self._pl_days.setValue(7 if self.plugin_id == "sprint-7day-kit" else 60)
        self._pl_days.setSuffix(" 天")

        self._pl_mins = QSpinBox()
        self._pl_mins.setRange(20, 360)
        self._pl_mins.setSingleStep(10)
        self._pl_mins.setValue(120 if self.plugin_id == "sprint-7day-kit" else 90)
        self._pl_mins.setSuffix(" 分钟/天")

        lay.addLayout(toolbar(
            label("目标考试"), self._pl_exam,
            label("距考"), self._pl_days,
            label("每日"), self._pl_mins,
            None,
            button("复制 Markdown", self._copy_plan, "Secondary"),
            button("导出计划单", self._export_plan, "Primary"),
        ))
        self._pl_focus = label("", "Muted")
        lay.addWidget(self._pl_focus)
        self.body.addWidget(ctrl)

        self._pl_host = QVBoxLayout()
        self._pl_host.setSpacing(12)
        self.body.addLayout(self._pl_host)

        self._pl_exam.currentIndexChanged.connect(lambda _: self._draw_planner())
        self._pl_days.valueChanged.connect(lambda _: self._draw_planner())
        self._pl_mins.valueChanged.connect(lambda _: self._draw_planner())
        self._draw_planner()

    def _compute_schedule(self):
        days = self._pl_days.value()
        mins = self._pl_mins.value()
        cursor = 1
        rem = days
        out = []
        for idx, ph in enumerate(self._pl_phases):
            span = max(1, rem) if idx == len(self._pl_phases) - 1 else max(1, round(days * float(ph.get("ratio", 0.25))))
            rem = max(1, rem - span)
            start = cursor
            end = min(days, start + span - 1)
            cursor = end + 1
            actual = max(1, end - start + 1)
            hours = round(actual * mins / 60.0, 1)
            out.append({**ph, "start": start, "end": end, "actualDays": actual, "hours": hours})
        return out

    def _planner_key(self, exam_id: str, ph_id: str, idx: int) -> str:
        return f"{exam_id}:{ph_id}:{idx}" if self.plugin_id == "exam-planner" else f"{self.plugin_id}:{exam_id}:{ph_id}:{idx}"

    def _plan_markdown(self) -> str:
        exam_id = self._pl_exam.currentData() or "cet6"
        info = self._pl_exams.get(exam_id) or {"name": exam_id, "focus": []}
        days = self._pl_days.value()
        mins = self._pl_mins.value()
        lines = [
            f"# {info.get('name', exam_id)} · {days} 天冲刺备考计划",
            f"- 每日投入：{mins} 分钟（总计约 {days * mins / 60.0:.1f} 小时）",
            f"- 核心主攻：{' / '.join(info.get('focus') or [])}",
            "",
        ]
        for ph in self._compute_schedule():
            lines.append(f"## {ph['name']}（第 {ph['start']}–{ph['end']} 天 · 共 {ph['actualDays']} 天 / {ph['hours']} 小时）")
            lines.append(f"> {ph.get('goal', '')}")
            for i, task in enumerate(ph.get("tasks") or []):
                mark = "x" if self.manager.planner_check(self._planner_key(exam_id, ph["id"], i)) else " "
                lines.append(f"- [{mark}] {task}")
            lines.append("")
        return "\n".join(lines)

    def _copy_plan(self):
        self._copy(self._plan_markdown())

    def _export_plan(self):
        exam_id = self._pl_exam.currentData() or "cet6"
        path, _ = QFileDialog.getSaveFileName(self, "导出备考计划", f"verba-plan-{exam_id}-{self._pl_days.value()}d.md", "Markdown (*.md)")
        if not path:
            return
        Path(path).write_text(self._plan_markdown(), encoding="utf-8")
        self.window.status.setText("已导出 Markdown 冲刺计划单")

    def _draw_planner(self):
        self._clear_layout(self._pl_host)
        exam_id = self._pl_exam.currentData() or "cet6"
        info = self._pl_exams.get(exam_id) or {"name": exam_id, "focus": []}
        self._pl_focus.setText("核心主攻：" + " · ".join(info.get("focus") or []))
        for ph in self._compute_schedule():
            card, lay = box("Card", 16, 8)
            lay.addLayout(toolbar(label(ph["name"], "Subhead"), None, label(f"第 {ph['start']}–{ph['end']} 天 · {ph['hours']} 小时", "Accent")))
            lay.addWidget(label(ph.get("goal", ""), "Muted"))
            for i, task in enumerate(ph.get("tasks") or []):
                key = self._planner_key(exam_id, ph["id"], i)
                cb = QCheckBox(task)
                cb.setChecked(self.manager.planner_check(key))
                cb.toggled.connect(lambda checked, k=key: self.manager.set_planner_check(k, checked))
                lay.addWidget(cb)
            self._pl_host.addWidget(card)

    # ---- View 5: Score Calculator ----
    def _build_calculator(self):
        models = list(self.data.get("models") or [])
        if not models:
            self.body.addWidget(label("估分模型数据缺失。", "Muted"))
            return
        self._sc_models = models
        self._sc_values: dict[str, dict[str, int]] = {}

        top, tlay = box("Card", 16, 10)
        self._sc_picker = ChoiceBox()
        for m in models:
            self._sc_picker.addItem(m["name"], m["id"])
        tlay.addLayout(toolbar(label("计分模型"), self._sc_picker, None, button("重置默认值", self._reset_calc, "Quiet")))
        self.body.addWidget(top)

        hero, hlay = box("Card", 18, 8)
        self._sc_total = label("", "Title")
        self._sc_status = label("", "Accent")
        hlay.addLayout(toolbar(self._sc_total, None, self._sc_status))
        self._sc_bar = QProgressBar()
        self._sc_bar.setTextVisible(False)
        hlay.addWidget(self._sc_bar)
        self._sc_tip = label("", "Muted")
        self._sc_note = label("", "Muted")
        hlay.addWidget(self._sc_tip)
        hlay.addWidget(self._sc_note)
        self.body.addWidget(hero)

        self._sc_host = QVBoxLayout()
        self._sc_host.setSpacing(10)
        self.body.addLayout(self._sc_host)
        self._sc_picker.currentIndexChanged.connect(lambda _: self._rebuild_calc_rows())
        self._rebuild_calc_rows()

    def _current_model(self) -> dict:
        mid = self._sc_picker.currentData()
        return next((m for m in self._sc_models if m["id"] == mid), self._sc_models[0])

    def _reset_calc(self):
        m = self._current_model()
        self._sc_values.pop(m["id"], None)
        self._rebuild_calc_rows()

    def _rebuild_calc_rows(self):
        self._clear_layout(self._sc_host)
        model = self._current_model()
        vals = self._sc_values.setdefault(model["id"], {s["id"]: int(s.get("defaultValue", 0)) for s in model["sections"]})
        self._sc_labels: dict[str, QWidget] = {}
        card, lay = box("Card", 16, 12)
        for sec in model["sections"]:
            sid = sec["id"]
            val_lbl = label("", "Muted")
            val_lbl.setWordWrap(False)
            self._sc_labels[sid] = val_lbl
            lay.addLayout(toolbar(label(sec["label"]), None, val_lbl))
            slider = QSlider(Qt.Orientation.Horizontal)
            slider.setRange(0, int(sec["max"]))
            slider.setValue(int(vals.get(sid, 0)))
            slider.valueChanged.connect(lambda v, k=sid: self._on_calc_change(k, v))
            lay.addWidget(slider)
        self._sc_host.addWidget(card)
        self._update_calc_summary()

    def _on_calc_change(self, sid: str, value: int):
        model = self._current_model()
        self._sc_values[model["id"]][sid] = int(value)
        self._update_calc_summary()

    def _update_calc_summary(self):
        model = self._current_model()
        vals = self._sc_values[model["id"]]
        total = 0.0
        weakest = None
        for sec in model["sections"]:
            v = int(vals.get(sec["id"], 0))
            w = float(sec.get("weight", 1))
            sc = v * w
            mx = int(sec["max"]) * w
            total += sc
            gap = mx - sc
            if weakest is None or gap > weakest[1]:
                weakest = (sec["label"], gap)
            lbl = self._sc_labels.get(sec["id"])
            if lbl is not None:
                lbl.setText(f"{sc:.1f} / {mx:.1f}（{v} / {sec['max']}）")
        rounded = round(total, 1)
        self._sc_total.setText(f"预估总分：{rounded:.1f} / {model['total']}")
        self._sc_bar.setRange(0, int(model["total"] * 10))
        self._sc_bar.setValue(min(int(model["total"] * 10), int(rounded * 10)))
        if rounded >= model["targetLine"]:
            self._sc_status.setText(f"冲刺高分档（超目标线 {rounded - model['targetLine']:.1f} 分）")
        elif rounded >= model["passLine"]:
            self._sc_status.setText(f"已过基准线（距目标差 {model['targetLine'] - rounded:.1f} 分）")
        else:
            self._sc_status.setText(f"距基准线 {model['passLine']} 差 {model['passLine'] - rounded:.1f} 分")
        self._sc_tip.setText(f"优先提分项：{weakest[0]}（当前失分约 {weakest[1]:.1f} 分）" if weakest else "")
        self._sc_note.setText(model.get("note", ""))
