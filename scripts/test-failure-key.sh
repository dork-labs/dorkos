#!/usr/bin/env bash
# Fixture suite for scripts/ci/failure-key.sh (DOR-5648 step 1): the key of one
# CI failure from its job log. Needs bash and node.
#
#   bash scripts/test-failure-key.sh
#
# scripts/fixtures/failure-key/ holds trimmed excerpts of real after-merge job
# logs from Dec 9-22 (the ci-steward baseline, after-merge-signatures.tsv gives
# the extractor's answer for each full log, and each excerpt gives the same
# answer). cancelled.log is made up in the same shape: no cancelled job's log
# survived in the baseline.
set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SCRIPT=$repo_root/scripts/ci/failure-key.sh
FX=$repo_root/scripts/fixtures/failure-key
tmp=$(mktemp -d -t failure-key-test.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
pass=0
fail=0
check() { # name, expected, actual
  if [ "$2" = "$3" ]; then pass=$((pass + 1)); else
    fail=$((fail + 1)); printf 'FAIL  %s\n        expected: %s\n        actual:   %s\n' "$1" "$2" "$3" >&2
  fi
}
run() { # check, file
  out=$(bash "$SCRIPT" "$1" <"$2" 2>&1)
  rc=$?
}
field() { sed -n "s/^$1: //p" <<<"$out"; }
key_of() { # check, file
  bash "$SCRIPT" "$1" <"$2" | sed -n 's/^key: //p'
}
expect() { # fixture, check, test, error, class
  run "$2" "$FX/$1.log"
  check "$1: exit 0" 0 "$rc"
  check "$1: test" "$3" "$(field test)"
  check "$1: error" "$4" "$(field error)"
  check "$1: class" "$5" "$(field class)"
}

# --- one fixture per kind of failure ------------------------------------------------
expect playwright-isolation-run1 'browser-test / browser-shard (2/6)' \
  '[chromium] tests/workbench/served-document-isolation.spec.ts › direct HTML navigation cannot read/write the app, cookies, storage or opener' \
  '"beforeAll" hook timeout of Nms exceeded.' test
expect playwright-chat-mock-shard6 'browser-test / browser-shard (6/6)' \
  '[chromium-mock] tests/chat-mock.spec.ts › Extensions — live remount on agent/cwd switch (DOR-363) › switching agents with no scoped extensio' \
  'Error: apiRequestContext.get: read ECONNRESET' test
expect playwright-timeout-ask-parks-shard6 'browser-test / browser-shard (6/6)' \
  '[chromium-mock] tests/conversation/ask-parks.ts › a prompt nobody answered in time › says the agent is waiting, draws no countdown, and stil' \
  'Test timeout of Nms exceeded.' test
expect vitest-assertion 'test / test-shard (3/10)' \
  'src/__tests__/snapshot-off-thread.test.ts > empties the copy without holding the thread for the VACUUM' \
  'AssertionError: expected N to be less than N' test
expect vitest-timeout-secret-writes-shard9 'test / test-shard (9/10)' \
  'src/services/core/hub/__tests__/secret-writes.test.ts > the write ledger > keeps the newest lines past its cap' \
  'Error: Test timed out in Nms.' test
expect shell-suite-load-gate 'scripts-test / harness' \
  'scripts/test-load-gate-turn.sh › and told when it got busy again, outside the line' \
  "'is busy again' not in: [load-gate] this bash job used next to no CPU for Nmin," test
expect smoke-packaged 'Desktop Smoke / packaged-runtime' \
  '[smoke-packaged]' 'AssertionError [ERR_ASSERTION]: Dialog: no still where the page was' test
expect no-test-macos-codex 'codex-binary-macos / codex-sandbox-macos' \
  - "this change can reach the macOS Codex suites and the macOS job ended 'failure'." test

# --- outages (Dec 16 Docker oauth, Dec 18 git in two shapes, Dec 22 artifact upload) -
expect docker-oauth-outage 'CLI Smoke Test / codex-docker-sandbox' \
  - 'ERROR: failed to authorize: failed to fetch oauth token: unexpected status from' infra
expect git-rpc-failed 'browser-test / browser-test' \
  - 'error: RPC failed; curl N GnuTLS recv error (N): The TLS connection was non-prop' infra
expect git-unable-to-access 'scripts-test / fixtures' \
  - "fatal: unable to access 'https://github.com/dork-labs/dorkos/': Failed to connec" infra
expect create-artifact-etimedout 'desktop-smoke / packaged-runtime' \
  - 'Failed to CreateArtifact: Unable to make request: ETIMEDOUT' infra

# --- cancelled ------------------------------------------------------------------------
expect cancelled 'browser-test / browser-shard (2/6)' - 'The operation was canceled.' cancelled

{ cat "$FX/playwright-isolation-run1.log"; echo '2026-12-09T10:31:40.0000000Z ##[error]The operation was canceled.'; } >"$tmp/fail-then-cancel.log"
run 'browser-test / browser-shard (2/6)' "$tmp/fail-then-cancel.log"
check 'a failing test, then the cancel: class test, keyed by the test' 'test|"beforeAll" hook timeout of Nms exceeded.' \
  "$(field class)|$(field error)"

# Output that only looks like a cancel must not hide a real failure.
printf '%s\n' '##[group]Run pnpm vitest' '##[endgroup]' 'The operation was canceled.' \
  ' FAIL  src/a.test.ts > connects' 'Error: boom' '##[error]Process completed with exit code 1.' >"$tmp/printed-cancel.log"
run 'test / test-shard (1/10)' "$tmp/printed-cancel.log"
check 'a printed cancel line, then a failing test: class test' 'test|src/a.test.ts > connects' "$(field class)|$(field test)"

printf '%s\n' '##[group]Run pnpm build' '##[endgroup]' 'The operation was canceled.' \
  '##[error]Process completed with exit code 1.' >"$tmp/printed-cancel-exit.log"
run 'test / build' "$tmp/printed-cancel-exit.log"
check 'a printed cancel line, then a non-zero exit: class test' test "$(field class)"

for e in 'Unable to download artifact(s): Artifact not found' \
  'The job running on runner GitHub Actions 1000123 has exceeded the maximum execution time of 60 minutes.'; do
  printf '%s\n' '##[group]Run pnpm build' '##[endgroup]' 'The operation was canceled.' "##[error]$e" >"$tmp/printed-cancel-error.log"
  run 'test / build' "$tmp/printed-cancel-error.log"
  check "a printed cancel line, then ##[error]${e:0:24}...: class test" test "$(field class)"
done

printf '%s\n' '##[group]Run pnpm build' '##[endgroup]' '##[error]The operation was canceled.' \
  '##[error]The operation was canceled.' >"$tmp/two-cancels.log"
run 'test / build' "$tmp/two-cancels.log"
check 'the cancel line twice is still a cancel' cancelled "$(field class)"

printf '%s\n' '##[group]Run pnpm test' '##[endgroup]' 'running...' \
  '##[error]The job running on runner GitHub Actions 1000123 has exceeded the maximum execution time of 60 minutes.' \
  '##[error]The operation was canceled.' >"$tmp/max-time.log"
run 'test / test-shard (1/10)' "$tmp/max-time.log"
check 'past the maximum execution time: class test, not infra or cancelled' \
  'test|The job running on runner GitHub Actions N has exceeded the maximum execution ti' \
  "$(field class)|$(field error)"

printf '%s\n' '##[group]Run gh api repos/x/y' '##[endgroup]' 'gh: HTTP 429: API rate limit exceeded for installation' \
  '##[error]Process completed with exit code 1.' >"$tmp/rate.log"
run 'release-watch / watch' "$tmp/rate.log"
check 'HTTP 429 / rate limit: infra' infra "$(field class)"

# --- keys -----------------------------------------------------------------------------
a=$(key_of 'browser-test / browser-shard (2/6)' "$FX/playwright-isolation-run1.log")
b=$(key_of 'browser-test / browser-shard (2/6)' "$FX/playwright-isolation-run2.log")
check 'same failure on two runs (Dec 9 10:18 and 16:00, shard 2/6): the same key' "$a" "$b"
check '... and the key is 12 hex characters' yes "$([[ $a =~ ^[0-9a-f]{12}$ ]] && echo yes || echo no)"

a=$(key_of 'test / test-shard (9/10)' "$FX/vitest-timeout-secret-writes-shard9.log")
b=$(key_of 'test / test-shard (4/10)' "$FX/vitest-timeout-secret-writes-shard4.log")
check 'the secret-writes timeout on shard 9/10 (Dec 13) and 4/10 (Dec 16): the same key' "$a" "$b"

a=$(key_of 'browser-test / browser-shard (2/6)' "$FX/playwright-isolation-run1.log")
b=$(key_of 'browser-test / browser-shard (6/6)' "$FX/playwright-isolation-run1.log")
check 'same test and error on browser-shard (2/6) and (6/6): the same key' "$a" "$b"
a=$(key_of 'test / community-pg' "$FX/vitest-assertion.log")
b=$(key_of 'test / community-packaged' "$FX/vitest-assertion.log")
check 'same test and error on two different jobs: different keys' yes "$([ "$a" != "$b" ] && echo yes || echo no)"
a=$(key_of 'test / test-shard' "$FX/vitest-assertion.log")
b=$(key_of 'test / test-shard (3/10) extra' "$FX/vitest-assertion.log")
check 'only a trailing (N/M) is dropped' yes "$([ "$a" != "$b" ] && echo yes || echo no)"

a=$(key_of 'browser-test / browser-shard (6/6)' "$FX/playwright-chat-mock-shard6.log")
b=$(key_of 'browser-test / browser-shard (6/6)' "$FX/playwright-timeout-ask-parks-shard6.log")
check 'a different test on the same job: a different key' yes "$([ "$a" != "$b" ] && echo yes || echo no)"

a=$(key_of 'scripts-test / fixtures' "$FX/git-unable-to-access.log")
b=$(key_of 'scripts-test / fixtures' "$FX/git-rpc-failed.log")
check 'the two Dec 18 git outage shapes are two keys' yes "$([ "$a" != "$b" ] && echo yes || echo no)"

if command -v sha256sum >/dev/null 2>&1; then sum() { sha256sum; }; else sum() { /usr/bin/shasum -a 256; }; fi
run 'scripts-test / harness' "$FX/shell-suite-load-gate.log"
want=$(printf 'v1\n%s\n%s\n%s' 'scripts-test / harness' "$(field test)" "$(field error)" | sum | cut -c1-12)
check 'the key is sha256 of v1, check, test and error, cut to 12' "$want" "$(field key)"
run 'test / test-shard (3/10)' "$FX/vitest-assertion.log"
want=$(printf 'v1\n%s\n%s\n%s' 'test / test-shard' "$(field test)" "$(field error)" | sum | cut -c1-12)
check '... with the shard suffix removed from the check' "$want" "$(field key)"
check 'exactly four lines, in order' 'test error key class' "$(cut -d: -f1 <<<"$out" | tr '\n' ' ' | sed 's/ $//')"

# --- normalisation: what changes between runs of one failure does not change the key --
norm_log() { # sha, port, tmp, ms
  printf '%s\n' '##[group]Run pnpm test' '##[endgroup]' \
    " FAIL  src/a.test.ts > connects" \
    "Error: connect ECONNREFUSED 127.0.0.1:$2 after $4ms (commit $1, $3/x.sock)" \
    '##[error]Process completed with exit code 1.'
}
norm_log 3f9a1c2 41231 /tmp/vitest-aa 1234 >"$tmp/n1.log"
norm_log 0b7de44 50112 /var/folders/zz/T/x 87 >"$tmp/n2.log"
run 'test / test-shard (1/10)' "$tmp/n1.log"
check 'temp paths, shas, ports and durations are normalised' \
  'Error: connect ECONNREFUSED <host>:N after Nms (commit <sha>, <tmp>' "$(field error)"
check '... so two runs that differ only there share a key' \
  "$(key_of 'test / test-shard (1/10)' "$tmp/n1.log")" "$(key_of 'test / test-shard (1/10)' "$tmp/n2.log")"

# --- what may reach stdout --------------------------------------------------------------
printf '%s\n' '##[group]Run x' '##[endgroup]' \
  $'Error: ✗ bad \x07bell ‮evil‬ café \x1b[31mred\x1b[0m' '##[error]Process completed with exit code 1.' >"$tmp/odd.log"
run 'x / y' "$tmp/odd.log"
check 'the error is printable ASCII only' 'Error: bad bell evil caf red' "$(field error)"
printf '%s\n' $' FAIL  src/b.test.ts > a ‮flipped‬ title' 'Error: boom' >"$tmp/bidi.log"
run 'x / y' "$tmp/bidi.log"
check 'the test id keeps no bidi characters' 'src/b.test.ts > a flipped title' "$(field test)"
long=$(printf 'Error: %0200d' 0)
printf '%s\n' '##[group]Run x' '##[endgroup]' "$long" '##[error]Process completed with exit code 1.' >"$tmp/long.log"
run 'x / y' "$tmp/long.log"
check 'the error is cut to 80 characters' yes "$([ "${#out}" -gt 0 ] && [ "$(field error | wc -c)" -le 81 ] && echo yes || echo no)"

printf '%s\n' 'nothing to see' >"$tmp/empty.log"
run 'x / y' "$tmp/empty.log"
check 'no error line at all: a fixed text, still four lines' '0|-|no error line found|test' \
  "$rc|$(field test)|$(field error)|$(field class)"

out=$(bash "$SCRIPT" </dev/null 2>&1)
check 'no check name: usage, exit 2' 2 "$?"
out=$(bash "$SCRIPT" '' </dev/null 2>&1)
check 'an empty check name: usage, exit 2' 2 "$?"

echo "failure-key fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
