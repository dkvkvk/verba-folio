"""Ephemeral test fixture. Emits synthetic grants only to its parent process."""
import argparse
import json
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
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="vf-local-") as tmp, socket.socket() as listener:
        store = Store(Path(tmp) / "test.sqlite")
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
        server = uvicorn.Server(uvicorn.Config(app_for(store, args.origin, auth_rate=200),
            host="127.0.0.1", port=port, ws="none", proxy_headers=False, access_log=False, log_level="error"))
        def close_on_eof():
            sys.stdin.read()
            server.should_exit = True
        def ready():
            while not server.started:
                time.sleep(.02)
            print(json.dumps(dict(url=f"http://127.0.0.1:{port}", invites=[store.invite() for _ in range(5)])), flush=True)
        for work in (close_on_eof, ready):
            threading.Thread(target=work, daemon=True).start()
        server.run(sockets=[listener])


if __name__ == "__main__":
    main()
