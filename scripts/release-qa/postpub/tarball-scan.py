#!/usr/bin/env python3
"""Secret scan of an extracted npm tarball (row 1b of postpub.py; run with python3 -I, pass the folder,
never run inside it).

Prints one line per finding and a last line: SCAN <PASS|FAIL> new=<n> known=<n> ab1=<n> maps=<n>.
Only NEW findings fail the scan. Known (non-blocking, Security 10-30):
  - an AKIA-shaped run inside base64 font data in a .css file (the 300 bytes around it are base64 too);
  - jose's "-----BEGIN PRIVATE KEY-----" format check in a .js or .map file;
  - the literal claude-ab1, counted as ab1=<n>: a name in the bundle, not a secret.
A file whose name looks like a secret (.env, .npmrc, id_rsa, *.pem, *.key, *.db ...) is always NEW.

Usage: tarball-scan.py <extracted package dir>"""
import os, re, sys

ROOT = sys.argv[1]
PATTERNS = {
    "aws-key": re.compile(rb"AKIA[0-9A-Z]{16}"),
    "anthropic-key": re.compile(rb"sk-ant-(?:api|admin)[0-9]{2}-[A-Za-z0-9_-]{20,}"),
    "openai-key": re.compile(rb"sk-(?:proj-)?[A-Za-z0-9]{40,}"),
    "github-token": re.compile(rb"(?:ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{60,}"),
    "slack-token": re.compile(rb"xox[abprs]-[0-9A-Za-z-]{10,}"),
    "npm-token": re.compile(rb"npm_[A-Za-z0-9]{36}"),
    "private-key": re.compile(rb"-----BEGIN [A-Z ]*PRIVATE KEY-----"),
}
B64 = re.compile(rb"[A-Za-z0-9+/=]+")
BAD_NAMES = re.compile(r"(^|/)(\.env(\..*)?|\.npmrc|id_rsa|id_ed25519)$|\.(pem|key|p12|pfx|db|sqlite)$")
if not os.path.isdir(ROOT):
    print(f"SCAN FAIL no folder at {ROOT}")
    sys.exit(0)
new, known, ab1, maps, files_seen = [], [], 0, 0, 0
for dirpath, _, files in os.walk(ROOT):
    for f in files:
        p = os.path.join(dirpath, f); rel = os.path.relpath(p, ROOT)
        files_seen += 1
        if f.endswith(".map"): maps += 1
        if BAD_NAMES.search(rel): new.append(f"file-name {rel}")
        try:
            data = open(p, "rb").read()
        except OSError:
            continue
        ab1 += data.count(b"claude-ab1")
        for name, rx in PATTERNS.items():
            for m in rx.finditer(data):
                ctx = data[max(0, m.start() - 60):m.end() + 20]
                # An AKIA-shaped run inside a long base64 blob (embedded font data) is not a key: the 300 bytes on
                # each side are base64 too, and a real key never sits inside one.
                around = data[max(0, m.start() - 300):m.start()] + data[m.end():m.end() + 300]
                is_known = (name == "aws-key" and f.endswith(".css") and len(around) > 500 and B64.fullmatch(around) is not None) or \
                           (name == "private-key" and (f.endswith(".js") or f.endswith(".map")) and m.group(0) == b"-----BEGIN PRIVATE KEY-----")
                line = f"{name} {rel}@{m.start()} {ctx[:90]!r}"
                (known if is_known else new).append(line)
for l in new: print("NEW   " + l)
for l in sorted(set(k.split("@")[0] for k in known)): print("KNOWN " + l)
# An empty folder scans clean but proves nothing: fail it.
if not files_seen:
    print(f"SCAN FAIL no files under {ROOT}")
else:
    print(f"SCAN {'PASS' if not new else 'FAIL'} new={len(new)} known={len(known)} ab1={ab1} maps={maps}")
