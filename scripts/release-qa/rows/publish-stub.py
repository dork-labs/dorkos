#!/usr/bin/env python3
"""Loopback stub for DorkOS Publish + Cloud (12-13, 0.153.2 rows 1 app-half and 5).
Point the server at it with DORKOS_PUBLISH_URL=http://127.0.0.1:<port>/publish and DORKOS_CLOUD_URL=http://127.0.0.1:<port>/cloud.
Every request is appended to <log> as "<epoch> <METHOD> <path>" (path only: no headers, no body, so no keys are kept).
Answers: the first matching rule in the optional routes file (JSON list of {"method", "path_re", "status", "body"}),
else 503 with a problem body. Row 1's app half: a rule answering a share call 501 with the contract body
{"code":"sharing_off","status":501,"title":"Sharing pages is off."} (cloud-api PUBLISH_SHARING_OFF). Loopback only.
Usage: publish-stub.py <port> <log> [routes.json]"""
import http.server, json, re, sys, time

PORT, LOG = int(sys.argv[1]), sys.argv[2]
RFILE = sys.argv[3] if len(sys.argv) > 3 else None   # re-read on every request, so a driver can change answers between steps
def routes():
    try: return json.load(open(RFILE)) if RFILE else []
    except Exception: return []

class H(http.server.BaseHTTPRequestHandler):
    def _any(self):
        path = self.path.split('?')[0]
        with open(LOG, 'a') as f:
            f.write(f'{time.time():.3f} {self.command} {path}\n')
        n = int(self.headers.get('content-length') or 0)
        if n: self.rfile.read(n)
        status, body = 503, {'type': 'urn:qa:stub', 'title': 'QA stub', 'status': 503}
        for r in routes():
            if r.get('method', self.command) == self.command and re.fullmatch(r['path_re'], path):
                status, body = r['status'], r['body']; break
        raw = json.dumps(body).encode()
        self.send_response(status); self.send_header('content-type', 'application/json')
        self.send_header('content-length', str(len(raw))); self.end_headers(); self.wfile.write(raw)
    do_GET = do_POST = do_PUT = do_PATCH = do_DELETE = do_HEAD = _any
    def log_message(self, *a): pass

http.server.ThreadingHTTPServer(('127.0.0.1', PORT), H).serve_forever()
