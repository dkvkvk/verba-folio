"""Ephemeral test fixture. Emits synthetic grants only to its parent process."""
import argparse
import json
import secrets
import socket
import sys
import tempfile
import threading
import time
from pathlib import Path

import uvicorn

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from cloud_server.api import app_for
from cloud_server.store import Store


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--origin", action="append", default=[])
    parser.add_argument("--admin", action="store_true")
    parser.add_argument("--mail", action="store_true")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="vf-local-") as tmp, socket.socket() as listener:
        store = Store(Path(tmp) / "test.sqlite")
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
        url = f"http://127.0.0.1:{port}"
        if args.admin:
            from cloud_server.admin import AdminStore, admin_for, initialize
            from cloud_server.store import digest
            from cloud_server.test_api import wire
            setup = secrets.token_urlsafe(24)
            key_file = Path(tmp) / "passkey.json"
            initialize(key_file, digest(setup), time.time())
            key_file.chmod(0o600)
            url = f"http://localhost:{port}"
            account = store.account("演示账号_01", secrets.token_hex(16), "Web", store.invite())
            store.write(account["access"], wire(2048), secrets.token_hex(16), None, "*")
            store.account("演示账号_02", secrets.token_hex(16), "Qt", store.invite())
            store.invite()
            with store.transaction() as (db, now):
                db.execute("INSERT INTO mail_sources VALUES ('resend','demo@example.invalid',10,200)")
                db.executemany("INSERT INTO mail_delivery VALUES (?,?,'resend','limited')",
                               [(now - n * 100, f"test:fixture{n}") for n in range(2)])
            app = admin_for(AdminStore(store.path), url, key_file)
            config = dict(url=url, setup=setup)
        else:
            def mailbox(email, pin):
                print(json.dumps(dict(email=email, pin=pin)), flush=True)
            app = app_for(store, args.origin, auth_rate=200, mail_sender=mailbox if args.mail else None)
            config = dict(url=url, invites=[store.invite() for _ in range(5)])
        server = uvicorn.Server(uvicorn.Config(app,
            host="127.0.0.1", port=port, ws="none", proxy_headers=False, access_log=False, log_level="error"))
        def close_on_eof():
            sys.stdin.read()
            server.should_exit = True
        def ready():
            while not server.started:
                time.sleep(.02)
            print(json.dumps(config), flush=True)
        for work in (close_on_eof, ready):
            threading.Thread(target=work, daemon=True).start()
        server.run(sockets=[listener])


if __name__ == "__main__":
    main()
