"""Local-only CLI. Do not add these routes to the desktop backend."""
import argparse
import json
import os
from pathlib import Path

import uvicorn

from .api import app_for
from .mail import internal_key_from_env, sender_from_env, sending_config
from .mail_connections import MailConnections
from .store import Store


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--db", type=Path, required=True)
    cmd = p.add_subparsers(dest="action", required=True)
    start = cmd.add_parser("serve")
    start.add_argument("--origin", action="append", default=[])
    start.add_argument("--port", type=int, default=8787)
    start.add_argument("--tls-cert")
    start.add_argument("--tls-key")
    cmd.add_parser("invite")
    cmd.add_parser("stats")
    cmd.add_parser("recover").add_argument("archive")
    cmd.add_parser("backup").add_argument("destination", type=Path)
    cmd.add_parser("restore").add_argument("source", type=Path)
    args = p.parse_args()
    os.umask(0o077)
    if args.action == "restore":
        Store.restore(args.source, args.db)
        return
    server = Store(args.db)
    if args.action == "invite":
        print(server.invite())
    elif args.action == "recover":
        print(server.recovery(args.archive))
    elif args.action == "stats":
        print(json.dumps(server.stats(), indent=2))
    elif args.action == "backup":
        server.backup(args.destination)
    else:
        if bool(args.tls_cert) != bool(args.tls_key):
            p.error("Supply both --tls-cert and --tls-key")
        config = sending_config(server.path.parent)
        app = app_for(server, args.origin, mail_sender=sender_from_env(config),
                      mail_connections=MailConnections(server.path.parent, config),
                      internal_mail_key=internal_key_from_env(config))
        uvicorn.run(app, host="127.0.0.1", port=args.port,
                    ssl_certfile=args.tls_cert, ssl_keyfile=args.tls_key, proxy_headers=False,
                    access_log=False, limit_concurrency=16, ws="none")


if __name__ == "__main__":
    main()
