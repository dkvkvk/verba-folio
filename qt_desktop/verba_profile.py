"""GUI-thread side of Verba Cloud. Repeat interrupted writes using the existing LWW importers."""
import json
import threading
import time

from PySide6.QtCore import QObject, QThreadPool, Qt, Signal, Slot
from PySide6.QtWidgets import QApplication, QLineEdit, QPlainTextEdit, QTextEdit

from assistant import protect
from cloud_sync import apply_remote_payload, build_sync_payload, validate_native_archive, web_records_path
from runtime import write_json
from ui import Job
from verba_cloud import CloudError, VerbaClient, synchronize
from verba_merge import business, validate

CANCELLED = "同步已取消，本机记录已保留。"


class Profile:
    def __init__(self, window):
        self.window = window
        self.home = window.book.path.parent
        self.journal = self.home / "verba-merge-pending.json"
        self.device = self.home / "verba-account.dpapi"
        self.staged = self.home / "verba-study-pending.json"
        self.owner_file = self.home / "verba-local-owner.json"

    def fingerprint(self):
        db = self.window.content.database
        paths = (self.window.book.path, self.window.book.study.path, web_records_path(self.window),
                 self.staged, self.journal, db, db.with_name(db.name + "-wal"))
        result = [bool(self.window.api.client)]
        for path in paths:
            try:
                stat = path.stat()
                result.append((stat.st_mtime_ns, stat.st_size))
            except OSError:
                result.append(None)
        return tuple(result)

    def pending_study(self):
        study = json.loads(self.staged.read_text(encoding="utf-8"))
        if not isinstance(study, dict):
            raise ValueError("暂存的练习记录格式无效，原文件已保留。")
        validate_native_archive(study)
        return study

    def read(self):
        if self.journal.exists() or (self.window.api.client and self.staged.is_file()):
            self.resume()
        doc = build_sync_payload(self.window)
        if not self.window.api.client and self.staged.exists():
            doc["snapshot"]["study"] = self.pending_study()
        return doc

    def commit(self, before, doc):
        if business(self.read()) != before:
            return False
        # Durable intent before the first of SQLite, vocab-study, vocabulary and web-records.
        write_json(self.journal, validate(doc))
        self.resume()
        return business(self.read())

    def resume(self):
        if self.journal.is_file():
            doc = validate(json.loads(self.journal.read_text(encoding="utf-8")))
            study = doc["snapshot"]["study"]
            if study and not self.window.api.client:
                write_json(self.staged, study)
            apply_remote_payload(self.window, doc)
            self.journal.unlink()
        if self.window.api.client and self.staged.is_file():
            result = apply_remote_payload(self.window, {"snapshot": {"vocabulary": [], "study": self.pending_study()}})
            if not result["study_pending"]:
                self.staged.unlink()


class Controller(QObject):
    """The worker never touches a QWidget or the local API. Closing invalidates queued callbacks."""
    dispatch = Signal(object)
    changed = Signal()

    def __init__(self, window):
        super().__init__(window)
        self.window = window
        self.profile = Profile(window)
        self.client = self.job = self.owner = None
        self.secret = self.message = self.digest = ""
        self.automatic = self.remember = self.stay = self.failed = False
        self.dirty = True
        self.fingerprint = None
        self.retry_at = 0
        self.next_check = 0
        self.dispatch.connect(self._dispatch, Qt.ConnectionType.QueuedConnection)
        if self.profile.device.is_file():
            try:
                saved = json.loads(protect(json.loads(self.profile.device.read_text(encoding="utf-8")), decrypt=True))
                self.client = VerbaClient(saved["base"], saved["grant"])
                self.secret = saved["secret"]
                self.digest = saved["digest"]
                self.automatic = saved["automatic"]
                self.stay = True
                self.remember = bool(saved["secret"])
                self.activate(default=not self.digest and "auto_policy" not in saved)
            except (OSError, ValueError, KeyError, TypeError, AttributeError):
                self.message = "无法解锁此 Windows 用户保存的授权，请重新登录。"

    @property
    def linked(self):
        return self.client is not None and bool(self.client.grant)

    @property
    def managed(self):
        return self.linked and self.client.mode == "account"

    @property
    def other_owner(self):
        if not self.linked:
            return False
        try:
            return json.loads(self.profile.owner_file.read_text(encoding="utf-8")) != self.client.profile_id
        except FileNotFoundError:
            return False
        except (OSError, ValueError):
            return True

    def claim_local(self):
        if not self.profile.owner_file.exists() or self.other_owner:
            write_json(self.profile.owner_file, self.client.profile_id)

    def activate(self, *, default=True):
        self.dirty = True
        self.next_check = self.retry_at = 0
        if self.managed:
            self.secret, self.remember = "", False
            if default:
                self.automatic = not self.window.prefs.get("auto_sync")
        if self.other_owner:
            self.automatic = False
            self.message = "本机记录属于另一账号，已暂停自动同步。"
        elif self.client.resolving_mode:
            self.message = "正在检查云端档案…"
        elif self.managed:
            self.message = "已登录，正在自动同步。" if self.automatic else "已关闭自动同步。"
        elif self.client.mode and not self.secret:
            self.message = "旧档案需要原同步口令解锁。"
        else:
            self.message = "已登录。"

    def recover(self):
        try:
            self.profile.resume()
        except Exception:
            self.message = "本机合并尚未完成。请检查存储和题库后重试。"
            self.window.status.setText(self.message)

    def save(self):
        if not self.stay:
            self.profile.device.unlink(missing_ok=True)
        elif self.linked:
            data = dict(base=self.client.base, grant=self.client.grant, secret=self.secret if self.remember else "",
                        digest=self.digest, automatic=self.automatic, auto_policy=1)
            write_json(self.profile.device, protect(json.dumps(data, ensure_ascii=False)))

    def reset(self):
        self.remember = self.stay = self.automatic = self.failed = False
        self.client = None
        self.secret = self.digest = ""
        self.retry_at = 0
        self.dirty = True
        self.save()

    def cancel(self, owner=None):
        if self.job and (owner is None or self.owner is owner):
            self.job.stop.set()

    def same_target(self, job):
        return (self.job is job and self.client is job.account and self.window.verba is self
                and self.window.book is job.book
                and self.profile.home == self.window.book.path.parent)

    def active(self, job):
        return self.same_target(job) and not job.stop.is_set() and not self.window.cloud_closing

    @Slot(object)
    def _dispatch(self, call):
        job, action, done, result = call
        try:
            if not self.active(job):
                raise ValueError(CANCELLED)
            result.append((True, action()))
        except Exception as exc:
            result.append((False, exc))
        finally:
            done.set()

    def perform(self, client, task, success, *, owner=None, automatic=False, logout=False):
        w = self.window
        # Share the exclusion lock, not the 30 s cooldown for Git/WebDAV.
        # Account requests have their own debounce and server retry deadlines.
        if not w.cloud_gate.begin():
            return False

        def main(action):
            done = threading.Event()
            result = []
            self.dispatch.emit((job, action, done, result))
            while not done.wait(.1):
                if job.stop.is_set():
                    raise ValueError(CANCELLED)
            ok, value = result[0]
            if not ok:
                raise value
            return value

        def work(progress, stop):
            client.active = lambda: not stop.is_set() and self.client is job.account
            client.rotated = lambda: main(self.save) if self.stay and self.client is client else None
            try:
                return task(main), None
            except (CloudError, ValueError, OSError) as error:
                return None, error
            finally:
                client.rotated = lambda: None
                client.active = lambda: True

        def end(outcome):
            result, error = outcome
            try:
                if not self.same_target(job):
                    return
                active = self.active(job)
                if logout:
                    self.reset()
                if not active:
                    self.message = CANCELLED
                    return
                if error:
                    self.failed = True
                    if logout:
                        self.message = "已在本机退出，请在其他设备确认撤销。"
                    elif isinstance(error, CloudError) and error.revoked and client is self.client:
                        self.reset()
                        self.message = "此设备的登录已失效，本机学习记录已保留。请重新登录。"
                    elif isinstance(error, CloudError) and (error.status in (0, 412, 429) or error.status >= 500):
                        self.retry_at = time.monotonic() + max(30, error.delay)
                        self.dirty = True
                        self.message = "已保存在本机，联网后自动同步。" if automatic and error.status == 0 else str(error)
                    else:
                        self.message = "本机存储失败，请检查磁盘空间后重试。" if isinstance(error, OSError) else str(error)
                        if isinstance(error, CloudError) and error.status in (401, 403):
                            self.retry_at = float("inf")
                            self.message = "登录已失效，请退出后重新登录。"
                        elif automatic:
                            self.retry_at = time.monotonic() + 60
                            self.dirty = True
                else:
                    self.failed = False
                    success(result)
            except (OSError, ValueError, TypeError, KeyError):
                self.message = "未能保存设备设置或处理响应，请检查后重试。"
                self.failed = True
            finally:
                w.cloud_gate.finish()
                self.job = self.owner = None
                if not w.cloud_closing:
                    self.changed.emit()
                    w.refresh_cloud_badge()

        if not automatic:
            self.message = "正在核对，请稍候…"
        self.job = job = Job(work)
        job.account, job.book = self.client, w.book
        self.owner = owner
        job.signals.succeeded.connect(end, Qt.ConnectionType.QueuedConnection)
        job.signals.failed.connect(lambda _: end((None, ValueError("处理失败，未更新同步进度。"))),
                                   Qt.ConnectionType.QueuedConnection)
        self.changed.emit()
        QThreadPool.globalInstance().start(job)
        return True

    def sync(self, dialog=None, version=None):
        client = self.client
        automatic = dialog is None
        secret = (dialog.secret.text() if dialog else "") or self.secret
        if self.managed:
            secret = ""
        repeat = dialog.repeat.text() if dialog else ""
        if dialog:
            dialog.secret.clear()
            dialog.repeat.clear()

        def work(main):
            def commit(before, result):
                if self.client is not client or automatic and not self.can_auto():
                    return False
                return self.profile.commit(before, result)
            def read():
                if self.client is not client or automatic and (not self.automatic or self.other_owner):
                    raise ValueError(CANCELLED)
                if automatic:
                    self.claim_local()
                return self.profile.read()
            def confirm(summary):
                if version is None and client.mode and not self.other_owner:
                    return True
                return dialog.confirm(summary)
            return synchronize(client, secret, automatic=automatic, repeat=repeat, version=version,
                               read=lambda: main(read), commit=lambda b, r: main(lambda: commit(b, r)),
                               confirm=lambda summary: main(lambda: confirm(summary)),
                               choose=lambda items: main(lambda: dialog.select_record(items)),
                               backup=lambda wire: main(lambda: dialog.backup(wire)))

        def success(outcome):
            if not outcome:
                self.message = "已取消，未提交预览。"
                return
            self.secret = secret
            self.claim_local()
            if not self.digest:
                self.automatic = not self.window.prefs.get("auto_sync")
            self.digest = outcome["digest"]
            self.dirty = not outcome["clean"] or business(self.profile.read()) != self.digest
            self.fingerprint = self.profile.fingerprint()
            self.retry_at = 0
            self.next_check = time.monotonic() + 60
            self.window.auto_sync_requested = self.dirty
            self.message = ("还有待同步变更。" if self.dirty else
                            "已上传新的加密版本。" if outcome["sent"] else "同步完成，云端内容一致。")
            self.window.prefs["verba_last_sync"] = int(time.time())
            self.window.save_prefs()
            self.save()
        return self.perform(client, work, success, owner=dialog, automatic=automatic)

    def can_auto(self):
        w = self.window
        dialog = QApplication.activeModalWidget()
        ready = self.client.resolving_mode or self.automatic and (self.secret or self.managed) and not self.other_owner
        return (ready and not w.prefs.get("auto_sync") and w.isVisible() and not w.isMinimized() and not w.cloud_closing and
                (getattr(dialog, "control", None) is self or dialog is None and
                 not isinstance(QApplication.focusWidget(), (QLineEdit, QPlainTextEdit, QTextEdit))))

    def poll(self):
        w = self.window
        new = self.profile.fingerprint()
        if self.fingerprint != new:
            self.fingerprint = new
            self.dirty = True
            w.auto_sync_requested = True
            w.auto_sync_after = time.monotonic() + .75
        now = time.monotonic()
        if self.job or now < max(self.retry_at, w.auto_sync_after) or not self.can_auto():
            return
        if self.client.resolving_mode:
            client = self.client
            def resolved(_):
                self.activate(default=not self.digest)
                self.save()
            self.perform(client, lambda _: client.refresh_if_needed(), resolved, automatic=True)
        elif (w.auto_sync_requested or self.dirty or now >= self.next_check) and self.sync():
            w.auto_sync_requested = False
