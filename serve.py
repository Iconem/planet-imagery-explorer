#!/usr/bin/env python3
"""
Static server for the map, with HTTP range support.

python -m http.server cannot do byte serving: it ignores the Range header and
returns the whole file with status 200. PMTiles reads small byte ranges out of
an 84 MB archive, so it refuses to work against that server with

    "Server returned no content-length header or content-length exceeding
     request. Check that your storage backend supports HTTP Byte Serving."

This adds the missing 206 Partial Content handling. The nginx container does
the same thing natively, so this is only for local development.

    python serve.py           # serves ./site on http://localhost:8077
    python serve.py 9000      # a different port
"""
import http.server
import os
import re
import socketserver
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, "site")
DATA = os.path.join(HERE, "data")        # mounted at /data/ in the container
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8077


class RangeHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def translate_path(self, path):
        # /data/... comes from the data folder, as the container mounts it
        clean = path.split("?", 1)[0].split("#", 1)[0]
        if clean.startswith("/data/"):
            return os.path.join(DATA, *clean[len("/data/"):].split("/"))
        return super().translate_path(path)

    def end_headers(self):
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def send_head(self):
        rng = self.headers.get("Range")
        if not rng:
            return super().send_head()

        m = re.match(r"bytes=(\d*)-(\d*)", rng.strip())
        if not m:
            return super().send_head()

        path = self.translate_path(self.path)
        try:
            size = os.path.getsize(path)
            f = open(path, "rb")
        except OSError:
            self.send_error(404)
            return None

        start_s, end_s = m.group(1), m.group(2)
        if start_s:                       # bytes=START-[END]
            start = int(start_s)
            end = int(end_s) if end_s else size - 1
        else:                             # bytes=-SUFFIX (last N bytes)
            start = max(size - int(end_s), 0)
            end = size - 1
        end = min(end, size - 1)
        if start > end:
            self.send_error(416)          # range not satisfiable
            f.close()
            return None

        try:
            self.send_response(206)
            self.send_header("Content-Type", self.guess_type(path))
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
            self.send_header("Content-Length", str(end - start + 1))
            self.end_headers()
            f.seek(start)
            self.wfile.write(f.read(end - start + 1))
        except (ConnectionAbortedError, ConnectionResetError, BrokenPipeError):
            # the browser moved on and dropped the connection - harmless
            pass
        finally:
            f.close()
        return None                       # already written

    def log_message(self, fmt, *args):
        pass                              # keep the console readable


if __name__ == "__main__":
    socketserver.ThreadingTCPServer.allow_reuse_address = True
    with socketserver.ThreadingTCPServer(("", PORT), RangeHandler) as httpd:
        print(f"serving {ROOT} on http://localhost:{PORT}  (range requests supported)")
        print("Ctrl+C to stop")
        httpd.serve_forever()
