#!/usr/bin/env bash
# failure-key.sh — the key of one CI failure: check + first failing test + normalised error.
#
#   scripts/ci/failure-key.sh '<workflow> / <job>' < job-log
#
# DOR-5648 step 1 (plan: one failure, one warning). Reads one GitHub Actions job
# log on stdin and prints exactly four lines:
#
#   test: <first failing test id, or ->
#   error: <normalised error, at most 80 printable ASCII characters>
#   key: <first 12 hex of sha256("v1\n<check>\n<test>\n<error>")>
#   class: test|infra|cancelled
#
# <check> in the key is the check with a trailing shard suffix ` (N/M)` removed
# (`test / test-shard (9/10)` keys as `test / test-shard`), so one test that
# moves between shards stays one key (baseline: secret-writes failed on shard
# 9/10 on Dec 13 and 4/10 on Dec 16). Other than that, the key is made from the
# printed test and error lines, so anyone can recompute it from the output. Two
# runs of the same failure get the same key; a different test or error, or a
# different job, gets a different one. Alerts store it in a marker
# (`<!-- ci-failure-key v1 k=<key> -->`) so a repeat edits one issue instead of
# opening another (later steps of DOR-5648).
#
# The rules are a port of the baseline extractor (ci-steward
# docs/baselines/scripts/after_merge_extract.py, method in
# docs/baselines/data-2026-12-09_22/after-merge-signatures-method.md):
#   - ANSI codes and the runner's leading timestamp are stripped first;
#   - test id: the first Playwright, Vitest, shell-suite, smoke-script or
#     node:test failure line, top to bottom;
#   - error: the first error-looking line (noise skipped) in the 120 lines after
#     the test line, else in the failing step, else the first ##[error] line,
#     else "exit code N";
#   - normalisation: checkout and temp paths, shas, ports, durations and numbers
#     become placeholders, so two runs of one failure read alike.
# The extraction runs in node: the rules lean on look-ahead and look-behind
# (a sha is hex "with a letter in it", a number is kept after "code ", a shell
# case line is not a script verdict) and on non-greedy groups, which grep -E,
# sed and awk cannot express portably between the Ubuntu runner and macOS.
#
# class:
#   cancelled  the job was cancelled ("The operation was canceled.") with no
#              ##[error] line before it, no failing test, and no other
#              ##[error] line after it;
#   infra      the error line is an outage signature seen Dec 9-22: Docker
#              registry or oauth token errors, `error: RPC failed`,
#              `fatal: unable to access 'https://github.com/`, `Failed to
#              CreateArtifact`, too many requests / HTTP 429;
#   test       anything else, a job past its maximum execution time included.
#
# Nothing but these four lines reaches stdout: no raw log text beyond the
# normalised error, and the test id keeps no control or bidi characters.
# Exit codes: 0 printed; 2 usage, no node, or no hash tool.
# Fixtures: scripts/test-failure-key.sh.
set -euo pipefail

if [ $# -ne 1 ] || [ -z "$1" ]; then
  sed -n '4p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
  exit 2
fi
check=$1
NODE=${NODE:-node}
command -v "$NODE" >/dev/null 2>&1 || { echo "failure-key: node not found" >&2; exit 2; }
if command -v sha256sum >/dev/null 2>&1; then
  hash256() { sha256sum; }
elif [ -x /usr/bin/shasum ]; then
  hash256() { /usr/bin/shasum -a 256; }
else
  echo "failure-key: neither sha256sum nor /usr/bin/shasum found" >&2
  exit 2
fi

IFS= read -r -d '' prog <<'JS' || true
'use strict';
const fs = require('fs');
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
const TS = /^\ufeff?\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+Z ?/;

// --- test ids (first line, top to bottom, matching any of these) ---
const PW = /^\s*(?:##\[error\])?\s*\d+\) (?:\[(?<proj>[^\]]+)\] \u203a )?(?<file>[^:\s]+?\.[cm]?[jt]sx?):\d+:\d+ \u203a (?<title>.+?)\s*$/;
const SMOKE = /^\s*\[(?<name>[\w-]+)\] FAILED:?\s*$/;
const VT = /^\s*FAIL\s+(?:\S+\s{2,})?(?<file>\S+\.(?:test|spec)\.[cm]?[jt]sx?)\s+>\s+(?<title>.+?)\s*$/;
const SH_SCRIPT = /^FAIL\s+(?<file>\S+\.(?:sh|mjs|ts|js)) exited \d+/;
const SH_CASE = /^FAIL\s+(?<title>(?!\S+\.(?:sh|mjs|ts|js) exited).+?)(?: \u2014 (?<msg>.*))?$/;
const NODE_TEST = /^\s*not ok \d+ - (?<title>.+)$/;

// --- error lines: the first line in file order matching any of these ---
const ERR = [
  /has exceeded the maximum execution time of \d+ minutes/,
  /too many requests|rate limit exceeded|\b429\b/i,
  /^\s*(?:##\[error\])?\s*(?:Error:\s+)?Test timed out in \d+ms/,
  /\btimeout of \d+ms exceeded/i,
  /^\s*(?:##\[error\])?\s*(?:Uncaught\s+)?(?:[A-Z]\w*)?(?:Error|Exception)(?:\s*\[\w+\])?:\s+\S/,
  /^\s*(?:##\[error\])?\s*(?:error: RPC failed|fatal: .+)/,
  /\b(?:ENOENT|ECONNREFUSED|ETIMEDOUT|ECONNRESET|EADDRINUSE)\b/,
  /^\s*(?:#\d+ )?ERROR: \S/,
  /^\s*\u2717 .+/,
  /Docker pull failed|Failed to CreateArtifact/,
  /^\s*(?:Expected|Received):\s/,
  /^\s*ERR_PNPM_\w+.*/,
];
const NOISE = /echo ['"]::error|^\s*\d+:\d+\s+warning|\[(?:debug|info|warn)\]|dist\/assets\/|^\s*at |If this is a long-running test|^\s*\u276f |Error: Command failed: |ERR_PNPM_RECURSIVE_(?:EXEC|RUN)_FIRST_FAIL|^\s*\[[\w-]+\] FAILED/;
const EXIT = /##\[error\]Process completed with exit code (\d+)/;
const CANCEL = /^(?:##\[error\])?The operation was canceled\.\s*$/;
const INFRA = /failed to fetch oauth token|failed to authorize|error from registry|Docker pull failed|error: RPC failed|fatal: unable to access 'https:\/\/github\.com\/|Failed to CreateArtifact|too many requests|rate limit exceeded|\b429\b/i;

const cut = (s, n) => Array.from(s).slice(0, n).join('');

function norm(s) {
  s = s.replace(ANSI, '');
  s = s.replace(/^\s*##\[error\]\s*/, '');
  s = s.replace(/(?:\/home\/runner|\/Users\/runner|\/github)\/work\/[^ ]*?\/dorkos\/dorkos\//g, '');
  s = s.replace(/(?:\/tmp|\/var\/folders|\/private\/var\/folders|\/home\/runner\/work\/_temp|\/Users\/runner\/work\/_temp|[A-Z]:\\\S*?Temp)\S*/g, '<tmp>');
  s = s.replace(/^\d\d:\d\d:\d\d\.\d+ \u203a /, ''); // in-app log timestamps
  s = s.replace(/^#\d+ /, ''); // docker build step number
  s = s.replace(/\b(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/g, '<sha>');
  s = s.replace(/\d+(?:\.\d+)?\s?(ms|s|min|m)\b/g, 'N$1'); // durations
  s = s.replace(/(?<=[:\s])(?:127\.0\.0\.1|localhost):\d+/g, '<host>:N'); // ports
  s = s.replace(/\b\d+\.\d+\b(?!\s?(?:ms|s|min|m)\b)/g, 'N'); // floats
  s = s.replace(/\bport \d+\b/g, 'port N');
  s = s.replace(/\b(stream|pid|line|curl) \d+/g, '$1 N');
  s = s.replace(/\(-?\d+\)/g, '(N)');
  s = s.replace(/\berr \d+\b/g, 'err N');
  s = s.replace(/\b\d{3,}\b(?<!\bcode \d{3})/g, 'N');
  s = s.replace(/\s+/g, ' ').trim();
  return cut(s, 80);
}

function firstErr(lines, lo, hi) {
  for (let i = lo; i < Math.min(hi, lines.length); i++) {
    const l = lines[i];
    if (NOISE.test(l)) continue;
    if (ERR.some((p) => p.test(l))) return l;
  }
  return null;
}

// The failing step: from the last top-level "##[group]Run " before the first
// "##[error]" line (past that step's script header) to that error line.
function failingStep(lines) {
  const errI = lines.findIndex((l) => l.startsWith('##[error]'));
  if (errI < 0) return [0, lines.length, null];
  let start = 0;
  for (let i = errI; i >= 0; i--) {
    if (lines[i].startsWith('##[group]Run ')) { start = i; break; }
  }
  for (let i = start; i < errI; i++) {
    if (lines[i].startsWith('##[endgroup]')) { start = i + 1; break; }
  }
  return [start, errI + 1, errI];
}

const text = fs.readFileSync(0).toString('utf8');
const lines = text.split(/\r\n|\r|\n/).map((raw) => raw.replace(ANSI, '').replace(TS, ''));
if (lines.length && lines[lines.length - 1] === '' && /[\r\n]$/.test(text)) lines.pop();

let testId = '';
let anchor = null;
for (let i = 0; i < lines.length; i++) {
  const l = lines[i];
  let m;
  if ((m = PW.exec(l))) {
    testId = (m.groups.proj ? `[${m.groups.proj}] ` : '') + `${m.groups.file} \u203a ${m.groups.title}`;
    anchor = i; break;
  }
  if ((m = VT.exec(l))) { testId = `${m.groups.file} > ${m.groups.title}`; anchor = i; break; }
  if ((m = SH_SCRIPT.exec(l))) {
    // the case that failed is the last 'FAIL <case>' line before the script verdict
    let kase = '';
    for (let j = i - 1; j > Math.max(i - 400, -1); j--) {
      const c = SH_CASE.exec(lines[j]);
      if (c) { kase = c.groups.title; anchor = j; break; }
    }
    testId = m.groups.file + (kase ? ` \u203a ${kase}` : '');
    if (anchor === null) anchor = i;
    break;
  }
  if ((m = SMOKE.exec(l))) { testId = `[${m.groups.name}]`; anchor = i; break; }
  if ((m = NODE_TEST.exec(l))) { testId = m.groups.title; anchor = i; break; }
}
testId = cut(testId.replace(/\s+/g, ' ').trim(), 140);

const [s, e, errI] = failingStep(lines);
let error = null;
if (anchor !== null) {
  const c = SH_CASE.exec(lines[anchor]);
  if (c && c.groups.msg) error = c.groups.msg;
  else error = firstErr(lines, anchor + 1, anchor + 120);
}
if (error === null) error = firstErr(lines, s, e);
if (error === null && errI !== null && !EXIT.test(lines[errI])) error = lines[errI];
if (error === null) {
  const ex = lines.map((l) => EXIT.exec(l)).filter(Boolean);
  error = ex.length ? `exit code ${ex[0][1]}` : 'no error line found';
}
const rawError = error;
error = norm(error);

// cancelled: a cancel line with no ##[error] before it, no failing test anywhere
// and no other ##[error] after it. A test can print the cancel line, and a real
// failure must never be dropped as a cancel.
let klass = 'test';
const cancelI = lines.findIndex((l) => CANCEL.test(l));
const firstErrorLine = lines.findIndex((l) => l.startsWith('##[error]'));
const errorAfter = lines.some((l, i) => i > cancelI && l.startsWith('##[error]') && !CANCEL.test(l));
if (cancelI >= 0 && (firstErrorLine < 0 || firstErrorLine >= cancelI) && anchor === null && !errorAfter) {
  klass = 'cancelled';
} else if (INFRA.test(rawError)) {
  klass = 'infra';
}

// Printed fields: the error as printable ASCII only; the test id without
// control, zero-width or bidi characters.
const ascii = (t) => t.replace(/[^\x20-\x7e]/g, '').replace(/ +/g, ' ').trim();
const safe = (t) => t.replace(/[\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').replace(/ +/g, ' ').trim();
process.stdout.write(`${safe(testId) || '-'}\n${ascii(error) || '-'}\n${klass}\n`);
JS

result=$("$NODE" -e "$prog")
{ IFS= read -r test; IFS= read -r error; IFS= read -r class; } <<<"$result"
key_check=$(printf '%s' "$check" | sed -E 's/ \([0-9]+\/[0-9]+\)$//')
key=$(printf 'v1\n%s\n%s\n%s' "$key_check" "$test" "$error" | hash256 | cut -c1-12)
printf 'test: %s\nerror: %s\nkey: %s\nclass: %s\n' "$test" "$error" "$key" "$class"
