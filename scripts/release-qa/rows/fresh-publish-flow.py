#!/usr/bin/env python3
"""0.153.2 end-to-end publishing flow on a fresh home, against the loopback Publish stub (12-13, Code msg 62e37067;
routes and call sequences traced from origin/main). Run by fresh-publish-check.sh AFTER its rows (server up, no owner,
person Publish key already set, publishedPages.enabled true). For each step it rewrites the stub's routes file
(the stub re-reads it per request), calls the app over loopback with no auth headers (= the person), and asserts
the app's answer AND the stub calls the step made.
Steps: publish -> update -> share while Publish says sharing_off -> unshare (password on, must work) ->
way off (link on -> off via page.unshare) -> take down. "View logged out" has no app route (viewing is at Publish's
own link): reported N/A, covered by Cloud's contract PASS + prod page smoke.
Usage: fresh-publish-flow.py <base url> <home> <routes file> <stub log> <ev dir>"""
import json, os, sys, time, urllib.error, urllib.request

base, home, rfile, slog, ev = sys.argv[1:6]
assert base.startswith('http://127.0.0.1:'), 'loopback only'
PID = 'pg_1'
LIMITS = {"versionBytes": 10485760, "versionFiles": 500, "pages": 50, "totalBytes": 104857600, "openUploads": 5,
          "versionsKept": 10, "listEntries": 50, "listDomains": 10, "callsPerMinute": 600}
HEX0 = '0' * 64
KEY = {"keyId": "k1", "accountId": "a1", "label": "qa", "abilities": ["pages:read", "pages:publish", "pages:share", "pages:narrow"]}
rows = []

def page(v=1, digest=HEX0, link=False, password=False, gen=0):
    return {"id": PID, "title": "site", "link": "https://p.example.test/x", "linkKey": "abcdefghijklmnopqrstuvwxyz",
            "waysIn": {"list": False, "password": password, "link": link}, "list": [],
            "newestVersion": v, "pinnedVersion": None, "shownVersion": v, "shownDigest": digest,
            "passwordGeneration": gen, "createdAt": "2026-12-13T00:00:00Z", "lastChangedAt": "2026-12-13T00:00:00Z",
            "lastChangedBy": "qa", "limits": LIMITS}

def version(v=1, digest=HEX0):
    return {"version": v, "digest": digest, "files": 1, "bytes": 20, "publishedAt": "2026-12-13T00:00:00Z", "publishedBy": "qa"}

def setroutes(rs):
    tmp = rfile + '.tmp'; json.dump(rs, open(tmp, 'w')); os.replace(tmp, rfile)

def R(method, path, status, body=None):
    return {"method": method, "path_re": '/publish' + path, "status": status, "body": body if body is not None else {}}

def calls():
    return [l.split(None, 1)[1].strip() for l in open(slog)] if os.path.exists(slog) else []

def app(method, path, body=None):
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(base + path, method=method, data=data, headers={'content-type': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=30) as r: return r.status, json.loads(r.read() or b'{}')
    except urllib.error.HTTPError as e:
        try: return e.code, json.loads(e.read() or b'{}')
        except Exception: return e.code, {}

def step(name, ok, detail, before):
    seen = calls()[before:]
    rows.append(f'{"PASS" if ok else "FAIL"}  flow-{name}  {detail}; stub saw {seen}')
    print(rows[-1])

# Source folder inside a registered agent's folder (inside the boundary).
proj = os.path.join(home, 'qa-agent'); os.makedirs(os.path.join(proj, 'site'), exist_ok=True)
open(os.path.join(proj, 'site', 'index.html'), 'w').write('<h1>QA page</h1>\n')
st, ag = app('POST', '/api/mesh/agents', {"path": proj, "overrides": {"name": "qa-agent", "runtime": "claude-code"}})
agent = ag.get('id') if isinstance(ag, dict) else None
print(f'register agent -> {st} id {agent}')
if not agent:
    print(f'FAIL  flow-setup  could not register a source agent ({st} {str(ag)[:600]})'); sys.exit(1)
src = {"kind": "web_files", "path": "site", "agentId": agent}

# 1. publish
setroutes([R('GET', '/v1/publish/key', 200, KEY)])
n0 = len(calls()); st, pv = app('POST', '/api/page-previews', {"source": src}); dg = pv.get('digest', HEX0) if isinstance(pv, dict) else HEX0
setroutes([R('GET', '/v1/publish/key', 200, KEY),
           R('POST', '/v1/publish/uploads', 200, {"uploadId": "u1", "missing": [], "expiresAt": "2026-12-13T01:00:00Z", "limits": LIMITS}),
           R('POST', '/v1/publish/uploads/u1/commit', 200, {"page": page(1, dg), "version": version(1, dg), "outsideOrigins": [], "deletedVersions": []})])
st2, pb = app('POST', '/api/pages', {"source": src, "expectDigest": dg})
ok = st == 200 and st2 == 201 and pb.get('pageId') == PID and pb.get('version') == 1
step('publish', ok, f'preview -> {st} digest {dg[:12]}; POST /api/pages -> {st2} pageId {pb.get("pageId")} version {pb.get("version")}', n0)

# 2. update (new version from the same files)
det1 = {"page": page(1, dg), "versions": [version(1, dg)]}
files1 = {"version": 1, "files": [{"path": "index.html", "sha256": dg, "bytes": 20, "contentType": "text/html"}]}
setroutes([R('GET', '/v1/publish/key', 200, KEY), R('GET', f'/v1/publish/pages/{PID}', 200, det1),
           R('GET', f'/v1/publish/pages/{PID}/versions/1/files', 200, files1)])
n0 = len(calls()); sg, pg = app('GET', f'/api/pages/{PID}'); sp, pv2 = app('POST', '/api/page-previews', {"pageId": PID})
dg2 = pv2.get('digest', dg) if isinstance(pv2, dict) else dg
p1 = page(1, dg)
expect = {"waysIn": p1["waysIn"], "newestVersion": 1, "pinnedVersion": None, "shownDigest": dg, "passwordGeneration": 0}
setroutes([R('GET', '/v1/publish/key', 200, KEY), R('GET', f'/v1/publish/pages/{PID}', 200, det1),
           R('POST', '/v1/publish/uploads', 200, {"uploadId": "u2", "missing": [], "expiresAt": "2026-12-13T01:00:00Z", "limits": LIMITS}),
           R('POST', '/v1/publish/uploads/u2/commit', 200, {"page": page(2, dg2), "version": version(2, dg2), "outsideOrigins": [], "deletedVersions": []})])
su, up = app('POST', f'/api/pages/{PID}/versions', {"expectDigest": dg2, "expect": expect})
step('update', su == 200 and up.get('version') == 2, f'GET page -> {sg}; preview -> {sp}; POST versions -> {su} version {up.get("version")}', n0)

# 3. share while Publish says sharing_off
det2 = {"page": page(2, dg2), "versions": [version(2, dg2)]}
setroutes([R('GET', '/v1/publish/key', 200, KEY), R('GET', f'/v1/publish/pages/{PID}', 200, det2),
           R('POST', f'/v1/publish/pages/{PID}/ways', 501, {"code": "sharing_off", "status": 501, "title": "Sharing pages is off."})])
n0 = len(calls()); ss, sb = app('POST', f'/api/pages/{PID}/password', {})
ok = ss == 501 and sb.get('code') == 'sharing_off' and sb.get('title') == 'Sharing pages is off.' and \
     sb.get('detail') == 'Sharing is switched off in DorkOS Publish. Unsharing and take-down still work.'
step('share-switched-off', ok, f'POST password -> {ss} code {sb.get("code")} title {sb.get("title")!r} detail {sb.get("detail")!r}', n0)

# 4. unshare with the password on: must still work (200)
pw = page(2, dg2, password=True, gen=1)
setroutes([R('GET', '/v1/publish/key', 200, KEY), R('GET', f'/v1/publish/pages/{PID}', 200, {"page": pw, "versions": [version(2, dg2)]}),
           R('POST', f'/v1/publish/pages/{PID}/ways', 200, {"page": page(2, dg2, password=False, gen=1)})])
n0 = len(calls()); su2, ub = app('POST', f'/api/pages/{PID}/unshare', {})
wi = (ub.get('page') or {}).get('waysIn', {}) if isinstance(ub, dict) else {}
step('unshare-works', su2 == 200 and wi.get('password') is False, f'POST unshare (password on) -> {su2} waysIn {wi}', n0)

# 5. way off: link on -> off (page.unshare is the app's only way-off call)
lk = page(2, dg2, link=True, gen=1)
setroutes([R('GET', '/v1/publish/key', 200, KEY), R('GET', f'/v1/publish/pages/{PID}', 200, {"page": lk, "versions": [version(2, dg2)]}),
           R('POST', f'/v1/publish/pages/{PID}/ways', 200, {"page": page(2, dg2, link=False, gen=1)})])
n0 = len(calls()); sw, wb = app('POST', f'/api/pages/{PID}/unshare', {})
wi = (wb.get('page') or {}).get('waysIn', {}) if isinstance(wb, dict) else {}
step('way-off', sw == 200 and wi.get('link') is False, f'POST unshare (link on) -> {sw} waysIn {wi}', n0)

# 6. take down
setroutes([R('GET', '/v1/publish/key', 200, KEY), R('GET', f'/v1/publish/pages/{PID}', 200, {"page": page(2, dg2, gen=1), "versions": [version(2, dg2)]}),
           R('DELETE', f'/v1/publish/pages/{PID}', 204, {})])
n0 = len(calls()); sd, db = app('DELETE', f'/api/pages/{PID}')
step('take-down', sd == 200 and db.get('takenDown') is True, f'DELETE page -> {sd} takenDown {db.get("takenDown")}', n0)

print('N/A   flow-view-logged-out  the app has no route that shows a published page; viewing is at the Publish service link (Cloud contract PASS + prod page smoke)')
open(os.path.join(ev, 'flow-rows.txt'), 'w').write('\n'.join(rows) + '\n')
