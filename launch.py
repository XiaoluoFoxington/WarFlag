"""Single-process LAN launcher, shared by source checkouts and the Windows bundle."""
from __future__ import annotations

import argparse
import os
import socket
import sys
import threading
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent
if (ROOT / 'runtime').is_dir() and (ROOT / 'packages').is_dir():
    # The embeddable Windows distribution uses an isolated python313._pth.
    sys.path[:0] = [str(ROOT), str(ROOT / 'packages')]


def main() -> None:
    import uvicorn

    from warflag.server import create_app

    parser = argparse.ArgumentParser(description='战棋 · WarFlag LAN')
    parser.add_argument('--host', default='0.0.0.0')
    parser.add_argument('--port', type=int, default=8765)
    parser.add_argument('--db', help='使用其他 SQLite 存档路径')
    parser.add_argument('--no-browser', action='store_true')
    args = parser.parse_args()
    os.chdir(ROOT)
    if not (ROOT / 'dist' / 'index.html').is_file():
        raise SystemExit('找不到网页资源，请先运行 npm ci 和 npm run build。')
    if not 1 <= args.port <= 65535:
        raise SystemExit('端口必须介于 1 和 65535。')
    service = create_app(db_path=args.db)
    server = uvicorn.Server(uvicorn.Config(
        service, host=args.host, port=args.port, access_log=False,
        proxy_headers=False, timeout_graceful_shutdown=4,
    ))
    local = '127.0.0.1' if args.host == '0.0.0.0' else args.host
    url = f'http://{local}:{args.port}/'

    def ready() -> None:
        done = threading.Event()
        while not server.started:
            if server.should_exit:
                return
            done.wait(0.12)
        print(f'\n  战棋  /  WARFLAG\n  本机浏览器：{url}', flush=True)
        if args.host == '0.0.0.0':
            try:
                for ip in sorted(set(socket.gethostbyname_ex(socket.gethostname())[2])):
                    if not ip.startswith(('127.', '169.254.')):
                        print(f'  局域网地址：http://{ip}:{args.port}/', flush=True)
            except OSError:
                pass
        print('  仅在可信网络中使用。请保持窗口开启，按 Ctrl+C 停止。\n', flush=True)
        if not args.no_browser:
            webbrowser.open(url)

    threading.Thread(target=ready, daemon=True).start()
    server.run()


if __name__ == '__main__':
    main()
