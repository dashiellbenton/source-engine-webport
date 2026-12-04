#!/usr/bin/env python3
"""Serve a WebGL build AND collect diagnostics from the running game.

The problem this solves: a WebGL build is a black box. Reading its console means driving a
browser, and asking the person testing to copy screenshots back is slow and lossy. So the
game posts its own console output and on-demand state dumps back to this server, which
appends them to a plain file that can just be read.

    ./devserve.py [port] [build_dir]
    tail -f BuildLogs/game-session.log

Endpoints (same origin as the build, so no CORS to negotiate):
    POST /dev/log     append the body to the session log
    POST /dev/reset   truncate the session log (new run)
    GET  /dev/ping    liveness check

Everything else is served as a normal static file, with the MIME types and COOP/COEP
headers a Unity WebGL build needs.
"""
import datetime
import http.server
import os
import sys

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8090
_HERE = os.path.dirname(os.path.abspath(__file__))
_DEFAULT_DIR = os.path.join(_HERE, "..", "builds")
BUILD_DIR = os.path.abspath(sys.argv[2]) if len(sys.argv) > 2 else _DEFAULT_DIR
LOG_PATH = os.path.join(_HERE, "..", "logs", "game-session.log" if PORT == 8090 else f"game-session-{PORT}.log")


class DevHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=BUILD_DIR, **kwargs)

    # ------------------------------------------------------------------ diagnostics

    def do_POST(self):
        if self.path.startswith("/dev/shot"):
            # POST /dev/shot?name  -> logs/shots/<name>.jpg (in-game screenshot probe)
            name = "".join(ch for ch in self.path.partition("?")[2] if ch.isalnum() or ch in "-_") or "shot"
            length = int(self.headers.get("Content-Length") or 0)
            data = self.rfile.read(length) if length else b""
            d = os.path.join(os.path.dirname(LOG_PATH), "shots")
            os.makedirs(d, exist_ok=True)
            with open(os.path.join(d, name + ".jpg"), "wb") as fh:
                fh.write(data)
            self.send_response(204)
            self.send_header("Content-Length", "0")
            super(http.server.SimpleHTTPRequestHandler, self).end_headers()
            return
        if self.path not in ("/dev/log", "/dev/reset"):
            self.send_error(404)
            return
        try:
            length = int(self.headers.get("Content-Length") or 0)
            body = self.rfile.read(length).decode("utf-8", "replace") if length else ""
        except Exception:
            body = ""

        os.makedirs(os.path.dirname(LOG_PATH), exist_ok=True)
        if self.path == "/dev/reset":
            with open(LOG_PATH, "w") as fh:
                fh.write("=== session started %s ===\n"
                         % datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S"))
        else:
            with open(LOG_PATH, "a") as fh:
                fh.write(body)
                if not body.endswith("\n"):
                    fh.write("\n")

        self.send_response(204)
        self.send_header("Content-Length", "0")
        super(http.server.SimpleHTTPRequestHandler, self).end_headers()

    def do_GET(self):
        if self.path == "/dev/ping":
            self.send_response(200)
            self.send_header("Content-Type", "text/plain")
            self.send_header("Content-Length", "2")
            super(http.server.SimpleHTTPRequestHandler, self).end_headers()
            self.wfile.write(b"ok")
            return
        super().do_GET()

    # ------------------------------------------------------------------ static files

    def end_headers(self):
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        self.send_header("Cache-Control", "no-store")
        # Only the build payload is brotli; never tag a diagnostics response with it.
        if self.path.endswith((".unityweb", ".br")):
            self.send_header("Content-Encoding", "br")
        super().end_headers()

    def guess_type(self, path):
        if path.endswith((".wasm.unityweb", ".wasm", ".wasm.br")):
            return "application/wasm"
        if path.endswith(".js.br"):
            return "application/javascript"
        if path.endswith(".br"):
            return "application/octet-stream"
        if path.endswith(".unityweb"):
            return super().guess_type(path[: -len(".unityweb")])
        return super().guess_type(path)

    def log_message(self, fmt, *args):
        pass


if __name__ == "__main__":
    os.makedirs(os.path.dirname(LOG_PATH), exist_ok=True)
    # Truncate here rather than when the game connects. The client hooks Unity's log
    # BEFORE the first scene loads, so a reset sent from the game would throw away the
    # boot-time messages that are the whole point of capturing early.
    with open(LOG_PATH, "w") as _fh:
        _fh.write("=== server started %s ===\n"
                  % datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S"))
    print("serving   %s" % BUILD_DIR)
    print("port      %d" % PORT)
    print("game log  %s" % LOG_PATH)
    http.server.HTTPServer(("", PORT), DevHandler).serve_forever()
