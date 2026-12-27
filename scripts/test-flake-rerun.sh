#!/usr/bin/env bash
# Fixture suite for scripts/flake-rerun.sh, which re-runs a pull request's
# failed test shards once when every failure is on ci/known-flakes.txt, and a
# failed codex-sandbox job once when its log holds a signature on
# ci/known-job-flakes.txt (.github/workflows/queue-flake-rerun.yml), and the one
# shard that ran out of time behind a slow checkout.
#
# Both ways it can be wrong are pinned. Re-running when it should not hides a
# real break behind a second roll of the dice, or re-runs a head twice.
# Leaving it red when it should not is the stuck pull request this exists to
# end. The verdicts run over saved inputs; the live half runs against a stubbed
# `gh` (GH=...) that answers from files and logs every call, so nothing reaches
# GitHub. The shard logs are shaped on the real one from #6119 (job
# 158721348446, 2026-12-23): raw colour escapes, timestamps, turbo's summary.
#
#   bash scripts/test-flake-rerun.sh

set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SCRIPT=$repo_root/scripts/flake-rerun.sh

if ! command -v jq >/dev/null 2>&1; then
  echo "flake-rerun fixtures: needs jq on PATH" >&2
  exit 2
fi

tmp=$(mktemp -d -t flake-rerun-test.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
pass=0
fail=0
out=""

check() { # name, expected, actual
  if [ "$2" = "$3" ]; then
    pass=$((pass + 1))
  else
    fail=$((fail + 1))
    printf 'FAIL  %s\n        expected: %s\n        actual:   %s\n        output:   %s\n' \
      "$1" "$2" "$3" "$out" >&2
  fi
}
has() { grep -qF -- "$2" <<<"$1" && echo yes || echo no; }

HEAD=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
FLAKE=apps/server/src/services/runtimes/opencode/__tests__/custody/stock-native-exit.test.ts
E=$'\033'

# A failed pull_request run of test.yml, first attempt, from this repository.
run_json() {
  jq -n --arg head "$HEAD" '{
    id: 101, workflow_id: 55, path: ".github/workflows/test.yml", event: "pull_request",
    status: "completed", conclusion: "failure", run_attempt: 1, head_sha: $head,
    repository: {full_name: "acme/widgets"}, head_repository: {full_name: "acme/widgets"},
    pull_requests: [{number: 7}]
  }'
}
# Shard 5 failed at the suite step, and the fan-in at "Require all shards green".
jobs_json() {
  jq -n '{total_count: 5, jobs: [
    {id: 1, name: "test-shard-count", conclusion: "success", steps: []},
    {id: 2, name: "test-shard (4/6)", conclusion: "success", steps: []},
    {id: 3, name: "test-shard (5/6)", conclusion: "failure", steps: [
      {name: "Install", conclusion: "success"},
      {name: "Run the affected packages'"'"' test suites (shard 5/6)", conclusion: "failure"}]},
    {id: 4, name: "community-pg", conclusion: "skipped", steps: []},
    {id: 9, name: "test", conclusion: "failure", steps: [
      {name: "Require the shard plan green", conclusion: "success"},
      {name: "Require all shards green", conclusion: "failure"}]}
  ]}'
}
head_runs_json() {
  jq -n --arg head "$HEAD" '{total_count: 1, workflow_runs: [
    {id: 101, workflow_id: 55, head_sha: $head, run_attempt: 1}]}'
}
pr_json() {
  jq -n --arg head "$HEAD" '{number: 7, state: "open",
    head: {sha: $head, repo: {full_name: "acme/widgets"}}}'
}

# One vitest run, as GitHub's raw job log carries it.
ts() { printf '2026-12-23T16:13:17.%07dZ ' "$RANDOM"; }
vitest_run() { # dir, label, failing paths...
  local dir=$1 label=$2 p
  shift 2
  printf '%s%s[1m%s[30m%s[46m RUN %s[49m%s[39m%s[22m %s[36mv4.1.11 %s[39m%s[90m/home/runner/work/x/x/%s%s[39m\n' \
    "$(ts)" "$E" "$E" "$E" "$E" "$E" "$E" "$E" "$E" "$E" "$dir" "$E"
  printf '%s %s[32m✓%s[39m %s[30m%s[42m %s %s[49m%s[39m src/fine.test.ts\n' "$(ts)" "$E" "$E" "$E" "$E" "$label" "$E" "$E"
  for p in "$@"; do
    printf '%s%s[41m%s[1m FAIL %s[22m%s[49m %s[30m%s[42m %s %s[49m%s[39m %s%s[2m > %s[22mreaps the sidecar\n' \
      "$(ts)" "$E" "$E" "$E" "$E" "$E" "$E" "$label" "$E" "$E" "$p" "$E" "$E"
    printf '%sSyntaxError: Unexpected end of JSON input\n' "$(ts)"
  done
  if [ $# -gt 0 ]; then
    printf '%s%s[2m Test Files %s[22m %s[1m%s[31m%d failed%s[39m%s[22m%s[2m | %s[22m%s[1m%s[32m662 passed%s[39m (664)\n' \
      "$(ts)" "$E" "$E" "$E" "$E" "$#" "$E" "$E" "$E" "$E" "$E" "$E" "$E"
    printf '%s ELIFECYCLE  Test failed. See above for more details.\n' "$(ts)"
  else
    printf '%s%s[2m Test Files %s[22m %s[1m%s[32m15 passed%s[39m (15)\n' "$(ts)" "$E" "$E" "$E" "$E" "$E"
  fi
}
flake_log() {
  vitest_run packages/db db
  vitest_run apps/server server src/services/runtimes/opencode/__tests__/custody/stock-native-exit.test.ts
  vitest_run apps/site site
  printf '%s Tasks:    31 successful, 32 total\n%sFailed:    @dorkos/server#test\n' "$(ts)" "$(ts)"
  printf '%s ERROR  run failed: command  exited (1)\n%s##[error]Process completed with exit code 1.\n' "$(ts)" "$(ts)"
}

# A fixture directory for the verdict: the passing case, then each test edits it.
case_dir() {
  local d=$tmp/$1
  mkdir -p "$d/logs"
  run_json >"$d/run.json"
  jobs_json >"$d/jobs.json"
  head_runs_json >"$d/head-runs.json"
  pr_json >"$d/pr.json"
  printf '# a comment\n%s  # owner=ci-steward ticket=DOR-5098 since=2026-12-23\n' "$FLAKE" >"$d/known-flakes.txt"
  flake_log >"$d/logs/3.log"
  echo "$d"
}
edit() { # file, jq filter
  local f=$1
  jq "$2" "$f" >"$f.new" && mv "$f.new" "$f"
}
verdict() { # prints "<VERDICT> <reason>"; the full output is left in $tmp/out
  bash "$SCRIPT" verdict "$1" >"$tmp/out" 2>&1
  sed -n 's/.* verdict=\([A-Z]*\) reason=\([a-z_-]*\).*/\1 \2/p' "$tmp/out" | tail -n1
}

# --- reruns ------------------------------------------------------------------

d=$(case_dir rerun)
check 'only a listed flake failed: re-run' 'RERUN known-flake' "$(verdict "$d")"
out=$(cat "$tmp/out")
check 'the verdict line has the fixed shape' yes \
  "$(has "$out" "flake-rerun run=101 head=$HEAD pr=7 verdict=RERUN reason=known-flake")"

d=$(case_dir twice-in-file)
{ vitest_run apps/server server src/services/runtimes/opencode/__tests__/custody/stock-native-exit.test.ts \
  | awk '/ FAIL /{print; print} !/ FAIL /'; } >"$d/logs/3.log"
check 'the same listed file failing twice counts once' 'RERUN known-flake' "$(verdict "$d")"

d=$(case_dir turbo-prefixed)
{
  printf '@dorkos/server:test: %s RUN  v4.1.11 /x/apps/server\n' ''
  printf '@dorkos/server:test:  FAIL  src/services/runtimes/opencode/__tests__/custody/stock-native-exit.test.ts > reaps\n'
  printf '@dorkos/server:test:  Test Files  1 failed | 3 passed (4)\n'
  printf ' Failed:    @dorkos/server#test\n'
} >"$d/logs/3.log"
check 'turbo-prefixed lines with no vitest label use the package' 'RERUN known-flake' "$(verdict "$d")"

d=$(case_dir repo-path)
{
  printf ' RUN  v4.1.11 /x\n FAIL  %s > reaps\n Test Files  1 failed | 3 passed (4)\n' "$FLAKE"
} >"$d/logs/3.log"
check 'a FAIL line with the path from the repository root' 'RERUN known-flake' "$(verdict "$d")"

d=$(case_dir caret-escapes)
flake_log | sed "s/$E/^[/g" >"$d/logs/3.log"
check 'colour codes as gh prints them (^[) are stripped too' 'RERUN known-flake' "$(verdict "$d")"

# --- unlisted or unclear failures --------------------------------------------

d=$(case_dir unlisted)
{
  vitest_run apps/server server src/services/runtimes/opencode/__tests__/custody/stock-native-exit.test.ts src/routes/__tests__/rooms.test.ts
  printf 'Failed:    @dorkos/server#test\n'
} >"$d/logs/3.log"
check 'a listed and an unlisted failure: skip' 'SKIP unlisted-failure' "$(verdict "$d")"

d=$(case_dir other-package)
{
  vitest_run apps/server server src/services/runtimes/opencode/__tests__/custody/stock-native-exit.test.ts
  vitest_run apps/client client src/services/runtimes/opencode/__tests__/custody/stock-native-exit.test.ts
  printf 'Failed:    @dorkos/server#test, @dorkos/client#test\n'
} >"$d/logs/3.log"
check 'the same relative path in another package is not the listed file' 'SKIP unlisted-failure' "$(verdict "$d")"

d=$(case_dir second-shard)
edit "$d/jobs.json" '.total_count = 6 | .jobs += [{id: 5, name: "test-shard (2/6)", conclusion: "failure",
  steps: [{name: "Run the affected packages'"'"' test suites (shard 2/6)", conclusion: "failure"}]}]'
vitest_run apps/client client src/app.test.tsx >"$d/logs/5.log"
check 'a second shard with an unlisted failure: skip' 'SKIP unlisted-failure' "$(verdict "$d")"

d=$(case_dir unlisted-only-list-comment)
printf '%s\n' "$FLAKE" >"$d/known-flakes.txt"
check 'a list entry with no owner or ticket counts for nothing' 'SKIP unlisted-failure' "$(verdict "$d")"

d=$(case_dir no-list)
rm -f "$d/known-flakes.txt"
check 'no list at all: skip' 'SKIP unlisted-failure' "$(verdict "$d")"

d=$(case_dir crashed-package)
{
  flake_log
  printf '%s RUN  v4.1.11 /x/apps/client\n' "$(ts)"
  printf '%s Error: worker exited unexpectedly\n' "$(ts)"
} >"$d/logs/3.log"
check 'a vitest run that started and never summarised: skip' 'SKIP unparseable-log' "$(verdict "$d")"

d=$(case_dir silent-package)
{ flake_log; printf 'Failed:    @dorkos/client#test\n'; } >"$d/logs/3.log"
check 'a package the runner says failed has no FAIL line: skip' 'SKIP unparseable-log' "$(verdict "$d")"

d=$(case_dir unhandled)
{ flake_log; printf '%s⎯⎯⎯ Unhandled Errors ⎯⎯⎯\n%s Errors  1 error\n' "$(ts)" "$(ts)"; } >"$d/logs/3.log"
check 'an unhandled error beside the flake: skip' 'SKIP unparseable-log' "$(verdict "$d")"

d=$(case_dir odd-fail-line)
{ flake_log; printf '%s FAIL  something we cannot read\n' "$(ts)"; } >"$d/logs/3.log"
check 'a FAIL line that names no test file: skip' 'SKIP unparseable-log' "$(verdict "$d")"

d=$(case_dir count-mismatch)
flake_log | sed 's/1 failed/2 failed/' >"$d/logs/3.log"
check 'the summary counts more failed files than FAIL lines: skip' 'SKIP unparseable-log' "$(verdict "$d")"

d=$(case_dir dotdot)
{ printf ' RUN  v4.1.11 /x\n FAIL  server  ../../%s > reaps\n Test Files  1 failed (1)\n' "$FLAKE"; } >"$d/logs/3.log"
check 'a path that climbs out of its package: skip' 'SKIP unparseable-log' "$(verdict "$d")"

d=$(case_dir no-fail-lines)
{ printf ' RUN  v4.1.11 /x\n Test Files  9 passed (9)\nerror TS2304: build broke\n'; } >"$d/logs/3.log"
check 'a shard that failed with no failing test: skip' 'SKIP no-failing-test' "$(verdict "$d")"

d=$(case_dir no-log)
rm -f "$d/logs/3.log"
check 'an unreadable shard log: skip' 'SKIP unreadable-log' "$(verdict "$d")"

# --- other jobs and steps ----------------------------------------------------

d=$(case_dir other-job)
edit "$d/jobs.json" '.total_count = 6 | .jobs += [{id: 6, name: "test-binary", conclusion: "failure",
  steps: [{name: "Run the binary CLI suites", conclusion: "failure"}]}]'
check 'a job other than a shard failed: skip' 'SKIP other-job-failed' "$(verdict "$d")"

d=$(case_dir other-step)
edit "$d/jobs.json" '(.jobs[] | select(.id == 3) | .steps[0].conclusion) = "failure"'
check 'a shard failed outside its suite step (install): skip' 'SKIP other-step-failed' "$(verdict "$d")"

d=$(case_dir fanin-step)
edit "$d/jobs.json" '(.jobs[] | select(.id == 9) | .steps[0].conclusion) = "failure"'
check 'the fan-in failed at more than "Require all shards green": skip' 'SKIP other-step-failed' "$(verdict "$d")"

d=$(case_dir cancelled)
edit "$d/jobs.json" '(.jobs[] | select(.id == 2) | .conclusion) = "cancelled"'
check 'a cancelled job: skip' 'SKIP job-cancelled' "$(verdict "$d")"

d=$(case_dir timed-out)
edit "$d/jobs.json" '(.jobs[] | select(.id == 3) | .conclusion) = "timed_out"'
check 'a timed-out shard: skip' 'SKIP job-timed_out' "$(verdict "$d")"

d=$(case_dir fanin-only)
edit "$d/jobs.json" '(.jobs[] | select(.id == 3) | .conclusion) = "success"'
check 'only the fan-in failed: skip' 'SKIP no-failed-shard' "$(verdict "$d")"

d=$(case_dir jobs-truncated)
edit "$d/jobs.json" '.total_count = 140'
check 'a job list with more jobs than it holds: skip' 'SKIP unreadable-jobs' "$(verdict "$d")"

# --- job flakes: codex-sandbox on a listed log signature ---------------------
#
# Shaped on run 51513155209 (#6177, 2026-12-24): codex-sandbox failed at its
# binary-suite step on the /tmp/.git race, and the fan-in at its Codex roll-up.

SIG="ENOENT: no such file or directory, stat '/tmp/.git'"
codex_jobs_json() {
  jq -n '{total_count: 5, jobs: [
    {id: 1, name: "test-shard-count", conclusion: "success", steps: []},
    {id: 2, name: "test-shard (4/6)", conclusion: "success", steps: []},
    {id: 3, name: "test-shard (5/6)", conclusion: "success", steps: []},
    {id: 20, name: "codex-sandbox", conclusion: "failure", steps: [
      {name: "Build the server'"'"'s workspace dependencies", conclusion: "success"},
      {name: "Run the real Codex binary and protected-file controls", conclusion: "failure"}]},
    {id: 9, name: "test", conclusion: "failure", steps: [
      {name: "Require all shards green", conclusion: "success"},
      {name: "Require the real Codex sandbox proof green", conclusion: "failure"}]}
  ]}'
}
codex_log() {
  printf '%s%s[2m{ level: 50, msg: "codex policy check failed",\n' "$(ts)" "$E"
  printf '%s  err: "Error: %s" }%s[22m\n' "$(ts)" "$SIG" "$E"
  printf '%s FAIL   server  src/services/runtimes/codex/app-server/__tests__/background-endings.binary.test.ts > ends at Stop\n' "$(ts)"
  printf '%s Test Files  1 failed | 4 passed (5)\n' "$(ts)"
}
codex_dir() {
  local d
  d=$(case_dir "$1")
  codex_jobs_json >"$d/jobs.json"
  rm -f "$d/logs/3.log"
  codex_log >"$d/logs/20.log"
  printf '# a comment\ncodex-sandbox\t%s\towner=ci-steward ticket=DOR-5098 since=2026-12-24\n' "$SIG" >"$d/known-job-flakes.txt"
  echo "$d"
}

d=$(codex_dir codex-rerun)
check 'codex-sandbox failed on a listed signature: re-run' 'RERUN known-job-flake' "$(verdict "$d")"

d=$(codex_dir codex-caret)
codex_log | sed "s/$E/^[/g" >"$d/logs/20.log"
check 'codex-sandbox: colour codes as gh prints them are stripped' 'RERUN known-job-flake' "$(verdict "$d")"

d=$(codex_dir codex-and-flake-shard)
edit "$d/jobs.json" '(.jobs[] | select(.id == 3)) |= (.conclusion = "failure" | .steps = [
    {name: "Run the affected packages'"'"' test suites (shard 5/6)", conclusion: "failure"}])
  | (.jobs[] | select(.id == 9) | .steps) = [{name: "Require all shards green", conclusion: "failure"}]'
flake_log >"$d/logs/3.log"
check 'codex-sandbox signature plus a listed shard flake: re-run' 'RERUN known-job-flake' "$(verdict "$d")"

d=$(codex_dir codex-and-unlisted-shard)
edit "$d/jobs.json" '(.jobs[] | select(.id == 3)) |= (.conclusion = "failure" | .steps = [
    {name: "Run the affected packages'"'"' test suites (shard 5/6)", conclusion: "failure"}])
  | (.jobs[] | select(.id == 9) | .steps) = [{name: "Require all shards green", conclusion: "failure"}]'
{ vitest_run apps/server server src/routes/__tests__/rooms.test.ts; printf 'Failed:    @dorkos/server#test\n'; } >"$d/logs/3.log"
check 'codex-sandbox signature plus an unlisted shard failure: skip' 'SKIP unlisted-failure' "$(verdict "$d")"

d=$(codex_dir codex-no-signature)
codex_log | grep -vF "$SIG" >"$d/logs/20.log"
check 'codex-sandbox failed without a listed signature: skip' 'SKIP unlisted-job-failure' "$(verdict "$d")"

d=$(codex_dir codex-near-signature)
codex_log | sed "s|/tmp/\\.git'|/tmp/.gitx'|" >"$d/logs/20.log"
check 'codex-sandbox: a near miss of the signature is no match' 'SKIP unlisted-job-failure' "$(verdict "$d")"

d=$(codex_dir codex-regex-entry)
printf 'codex-sandbox\tENOENT: .* stat .*/tmp/.git.*\towner=ci-steward ticket=DOR-5098\n' >"$d/known-job-flakes.txt"
check 'codex-sandbox: a list signature is a fixed string, never a pattern' 'SKIP unlisted-job-failure' "$(verdict "$d")"

d=$(codex_dir codex-plus-other-job)
edit "$d/jobs.json" '.total_count = 6 | .jobs += [{id: 6, name: "test-binary", conclusion: "failure",
  steps: [{name: "Run the binary CLI suites", conclusion: "failure"}]}]'
check 'codex-sandbox signature plus an unrelated failed job: skip' 'SKIP other-job-failed' "$(verdict "$d")"

d=$(codex_dir codex-no-log)
rm -f "$d/logs/20.log"
check 'codex-sandbox: an unreadable log: skip' 'SKIP unreadable-log' "$(verdict "$d")"

d=$(codex_dir codex-empty-log)
: >"$d/logs/20.log"
check 'codex-sandbox: an empty log: skip' 'SKIP unreadable-log' "$(verdict "$d")"

d=$(codex_dir codex-no-list)
rm -f "$d/known-job-flakes.txt"
check 'codex-sandbox: no job list at all: skip' 'SKIP unlisted-job-failure' "$(verdict "$d")"

d=$(codex_dir codex-entry-no-ticket)
printf 'codex-sandbox\t%s\towner=ci-steward\n' "$SIG" >"$d/known-job-flakes.txt"
check 'codex-sandbox: a list entry with no ticket counts for nothing' 'SKIP unlisted-job-failure' "$(verdict "$d")"

d=$(codex_dir codex-entry-other-job)
printf 'test-binary\t%s\towner=ci-steward ticket=DOR-5098\n' "$SIG" >"$d/known-job-flakes.txt"
check 'codex-sandbox: a signature listed for another job does not cover it' 'SKIP unlisted-job-failure' "$(verdict "$d")"

d=$(codex_dir codex-list-cannot-add-a-job)
edit "$d/jobs.json" '(.jobs[] | select(.id == 20) | .name) = "test-binary"'
printf 'test-binary\t%s\towner=ci-steward ticket=DOR-5098\n' "$SIG" >"$d/known-job-flakes.txt"
check 'a job the script does not name is never covered by the list' 'SKIP other-job-failed' "$(verdict "$d")"

d=$(codex_dir codex-other-step)
edit "$d/jobs.json" '(.jobs[] | select(.id == 20) | .steps[0].conclusion) = "failure"'
check 'codex-sandbox failed at another step too: skip' 'SKIP other-step-failed' "$(verdict "$d")"

d=$(codex_dir codex-proof-step)
edit "$d/jobs.json" '(.jobs[] | select(.id == 20) | .steps) = [
  {name: "Require both protected probes and reject missing binaries or skipped tests", conclusion: "failure"}]'
check 'codex-sandbox failed at its proof step, not its suite: skip' 'SKIP other-step-failed' "$(verdict "$d")"

d=$(codex_dir codex-fanin-shards-step)
edit "$d/jobs.json" '(.jobs[] | select(.id == 9) | .steps) = [{name: "Require all shards green", conclusion: "failure"}]'
check 'the fan-in red on the shards when no shard failed: skip' 'SKIP other-step-failed' "$(verdict "$d")"

d=$(codex_dir codex-fanin-other-step)
edit "$d/jobs.json" '(.jobs[] | select(.id == 9) | .steps) = [{name: "Require packaged community proof green", conclusion: "failure"}]'
check 'the fan-in red at a roll-up other than codex-sandbox'"'"'s: skip' 'SKIP other-step-failed' "$(verdict "$d")"

d=$(codex_dir codex-attempt-2)
edit "$d/run.json" '.run_attempt = 2'
check 'codex-sandbox signature on a second attempt: skip' 'SKIP already-rerun' "$(verdict "$d")"

d=$(codex_dir codex-head-rerun)
edit "$d/head-runs.json" '.workflow_runs += [{id: 99, workflow_id: 55, head_sha: "'"$HEAD"'", run_attempt: 2}]'
check 'codex-sandbox signature at a head already re-run: skip' 'SKIP head-already-rerun' "$(verdict "$d")"

# --- checkout timeouts: one shard GitHub ended at its time limit --------------
#
# Shaped on run 51872268428 (#6258, 2026-12-26): the shard's checkout took 548
# seconds, the job was `cancelled` at 45 minutes, the fan-in failed over it and
# the run's own conclusion was `cancelled`.

timeout_jobs_json() {
  jq -n '{total_count: 5, jobs: [
    {id: 1, name: "test-shard-count", conclusion: "success", steps: []},
    {id: 2, name: "test-shard (5/6)", conclusion: "success", steps: []},
    {id: 30, name: "test-shard (4/6)", conclusion: "cancelled", steps: [
      {name: "Set up job", status: "completed", conclusion: "success",
       started_at: "2026-12-26T00:41:12Z", completed_at: "2026-12-26T00:41:13Z"},
      {name: "Run actions/checkout@v7", status: "completed", conclusion: "success",
       started_at: "2026-12-26T00:41:13Z", completed_at: "2026-12-26T00:50:21Z"},
      {name: "Run the affected packages'"'"' test suites (shard 4/6)", status: "completed", conclusion: "success",
       started_at: "2026-12-26T00:50:52Z", completed_at: "2026-12-26T01:26:11Z"},
      {name: "Post Run actions/checkout@v7", status: "completed", conclusion: "success",
       started_at: "2026-12-26T01:26:11Z", completed_at: "2026-12-26T01:26:11Z"}]},
    {id: 4, name: "community-pg", conclusion: "skipped", steps: []},
    {id: 9, name: "test", conclusion: "failure", steps: [
      {name: "Require the shard plan green", conclusion: "success"},
      {name: "Require all shards green", conclusion: "failure"}]}
  ]}'
}
timeout_note() {
  jq -n '[{path: ".github", annotation_level: "failure", title: "",
    message: "The job has exceeded the maximum execution time of 45m0s"}]'
}
timeout_dir() {
  local d
  d=$(case_dir "$1")
  edit "$d/run.json" '.conclusion = "cancelled"'
  timeout_jobs_json >"$d/jobs.json"
  rm -f "$d/logs/3.log"
  timeout_note >"$d/annotations.json"
  echo "$d"
}
SHARD='(.jobs[] | select(.id == 30))'
CHECKOUT="($SHARD | .steps[1])"

d=$(timeout_dir timeout-rerun)
check 'timeout: one shard timed out behind a slow checkout: re-run' 'RERUN checkout-timeout' "$(verdict "$d")"

d=$(timeout_dir timeout-run-failed)
edit "$d/run.json" '.conclusion = "failure"'
check 'timeout: the same jobs under a run GitHub calls failed: re-run' 'RERUN checkout-timeout' "$(verdict "$d")"

d=$(timeout_dir timeout-in-checkout)
edit "$d/jobs.json" "$CHECKOUT"' |= (.conclusion = "cancelled" | .completed_at = "2026-12-26T01:26:11Z") | '"$SHARD"'.steps |= .[:2]'
check 'timeout: the checkout never finished on its own: re-run' 'RERUN checkout-timeout' "$(verdict "$d")"

d=$(timeout_dir timeout-by-hand)
echo '[]' >"$d/annotations.json"
check 'timeout: cancelled by hand, no annotation: skip' 'SKIP not-timed-out' "$(verdict "$d")"

d=$(timeout_dir timeout-other-note)
edit "$d/annotations.json" '.[0].message = "The operation was canceled."'
check 'timeout: only some other annotation: skip' 'SKIP not-timed-out' "$(verdict "$d")"

d=$(timeout_dir timeout-notice)
edit "$d/annotations.json" '.[0].annotation_level = "notice"'
check 'timeout: the words in a notice are not GitHub'"'"'s failure: skip' 'SKIP not-timed-out' "$(verdict "$d")"

d=$(timeout_dir timeout-notes-unreadable)
echo 'HTTP 502' >"$d/annotations.json"
check 'timeout: unreadable annotations: skip' 'SKIP unreadable-annotations' "$(verdict "$d")"
rm -f "$d/annotations.json"
check 'timeout: no annotations at all: skip' 'SKIP unreadable-annotations' "$(verdict "$d")"
echo '{"message": "Not Found"}' >"$d/annotations.json"
check 'timeout: an error body for annotations: skip' 'SKIP unreadable-annotations' "$(verdict "$d")"

d=$(timeout_dir timeout-normal-checkout)
edit "$d/jobs.json" "$CHECKOUT"'.completed_at = "2026-12-26T00:41:25Z"'
check 'timeout: a normal checkout, so the tests were slow: skip' 'SKIP checkout-normal' "$(verdict "$d")"
edit "$d/jobs.json" "$CHECKOUT"'.completed_at = "2026-12-26T00:44:12Z"'
check 'timeout: a 179-second checkout: skip' 'SKIP checkout-normal' "$(verdict "$d")"
edit "$d/jobs.json" "$CHECKOUT"'.completed_at = "2026-12-26T00:44:13Z"'
check 'timeout: a 180-second checkout: re-run' 'RERUN checkout-timeout' "$(verdict "$d")"

d=$(timeout_dir timeout-checkout-open)
edit "$d/jobs.json" "$CHECKOUT"' |= (.status = "in_progress" | .completed_at = null)'
check 'timeout: a checkout step with no end: skip' 'SKIP unreadable-checkout' "$(verdict "$d")"
edit "$d/jobs.json" "$SHARD"'.steps |= [.[] | select(.name | startswith("Run actions/checkout") | not)]'
check 'timeout: no checkout step: skip' 'SKIP unreadable-checkout' "$(verdict "$d")"

d=$(timeout_dir timeout-two-shards)
# shellcheck disable=SC2016  # $s is a jq variable
edit "$d/jobs.json" "$SHARD"' as $s | .total_count = 6 | .jobs += [$s | .id = 31 | .name = "test-shard (3/6)"]'
check 'timeout: two cancelled shards: skip' 'SKIP job-cancelled' "$(verdict "$d")"

d=$(timeout_dir timeout-and-failed-shard)
edit "$d/jobs.json" '(.jobs[] | select(.id == 2)) |= (.conclusion = "failure" | .steps = [
  {name: "Run the affected packages'"'"' test suites (shard 5/6)", conclusion: "failure"}])'
check 'timeout: another shard really failed: skip' 'SKIP job-cancelled' "$(verdict "$d")"

d=$(timeout_dir timeout-other-job)
edit "$d/jobs.json" "$SHARD"'.name = "test-binary"'
check 'timeout: the cancelled job is not a shard: skip' 'SKIP job-cancelled' "$(verdict "$d")"

d=$(timeout_dir timeout-and-other-job)
edit "$d/jobs.json" '.total_count = 6 | .jobs += [{id: 6, name: "test-binary", conclusion: "cancelled", steps: []}]'
check 'timeout: another job was cancelled beside the shard: skip' 'SKIP job-cancelled' "$(verdict "$d")"

d=$(timeout_dir timeout-shard-step-failed)
edit "$d/jobs.json" "$SHARD"'.steps[2].conclusion = "failure"'
check 'timeout: the shard'"'"'s own tests had failed: skip' 'SKIP other-step-failed' "$(verdict "$d")"

d=$(timeout_dir timeout-fanin-step)
edit "$d/jobs.json" '(.jobs[] | select(.id == 9) | .steps[0].conclusion) = "failure"'
check 'timeout: the fan-in failed at another step too: skip' 'SKIP job-cancelled' "$(verdict "$d")"

d=$(timeout_dir timeout-fanin-cancelled)
edit "$d/jobs.json" '(.jobs[] | select(.id == 9) | .conclusion) = "cancelled"'
check 'timeout: the fan-in was cancelled too: skip' 'SKIP job-cancelled' "$(verdict "$d")"

d=$(timeout_dir timeout-attempt-2)
edit "$d/run.json" '.run_attempt = 2'
check 'timeout: a second attempt: skip' 'SKIP already-rerun' "$(verdict "$d")"

d=$(timeout_dir timeout-head-rerun)
edit "$d/head-runs.json" '.workflow_runs += [{id: 99, workflow_id: 55, head_sha: "'"$HEAD"'", run_attempt: 2}]'
check 'timeout: a head already re-run: skip' 'SKIP head-already-rerun' "$(verdict "$d")"

d=$(case_dir cancelled-run-flake)
edit "$d/run.json" '.conclusion = "cancelled"'
check 'a listed flake in a cancelled run with no cancelled job: skip' 'SKIP run-cancelled' "$(verdict "$d")"

# --- the run, the head and the pull request ----------------------------------

d=$(case_dir attempt-2)
edit "$d/run.json" '.run_attempt = 2'
check 'a run already on its second attempt: skip' 'SKIP already-rerun' "$(verdict "$d")"

d=$(case_dir head-rerun)
edit "$d/head-runs.json" '.workflow_runs += [{id: 99, workflow_id: 55, head_sha: "'"$HEAD"'", run_attempt: 2}]'
check 'another run of test.yml for this head was re-run: skip' 'SKIP head-already-rerun' "$(verdict "$d")"

d=$(case_dir other-workflow-rerun)
edit "$d/head-runs.json" '.workflow_runs += [{id: 98, workflow_id: 77, head_sha: "'"$HEAD"'", run_attempt: 3}]'
check 'a re-run of another workflow on this head does not count' 'RERUN known-flake' "$(verdict "$d")"

d=$(case_dir head-runs-unreadable)
echo 'HTTP 502' >"$d/head-runs.json"
check 'an unreadable run list for the head: skip' 'SKIP unreadable-head-runs' "$(verdict "$d")"

d=$(case_dir fork)
edit "$d/run.json" '.head_repository.full_name = "someone/widgets"'
check 'a run from a fork: skip' 'SKIP fork' "$(verdict "$d")"

d=$(case_dir fork-pr)
edit "$d/pr.json" '.head.repo.full_name = "someone/widgets"'
check 'a pull request whose head is a fork: skip' 'SKIP fork' "$(verdict "$d")"

d=$(case_dir not-pr)
edit "$d/run.json" '.event = "merge_group"'
check 'a merge-queue run: skip (queue-reentry owns those)' 'SKIP not-a-pr-run' "$(verdict "$d")"

d=$(case_dir other-workflow)
edit "$d/run.json" '.path = ".github/workflows/typecheck.yml"'
check 'a run of another workflow: skip' 'SKIP not-test-workflow' "$(verdict "$d")"

d=$(case_dir green)
edit "$d/run.json" '.conclusion = "success"'
check 'a green run: skip' 'SKIP not-failed' "$(verdict "$d")"

d=$(case_dir no-pr)
edit "$d/run.json" '.pull_requests = []'
check 'a run that names no pull request: skip' 'SKIP no-pr' "$(verdict "$d")"

d=$(case_dir two-prs)
edit "$d/run.json" '.pull_requests = [{number: 7}, {number: 8}]'
check 'a run that names two pull requests: skip' 'SKIP no-pr' "$(verdict "$d")"

d=$(case_dir closed)
edit "$d/pr.json" '.state = "closed"'
check 'a closed pull request: skip' 'SKIP pr-closed' "$(verdict "$d")"

d=$(case_dir moved)
edit "$d/pr.json" '.head.sha = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"'
check 'the pull request moved on to a new head: skip' 'SKIP head-moved' "$(verdict "$d")"

d=$(case_dir unreadable-run)
echo 'not json' >"$d/run.json"
check 'an unreadable run: skip' 'SKIP unreadable-run' "$(verdict "$d")"

# --- the list ----------------------------------------------------------------

out=$(bash "$SCRIPT" check-list "$repo_root/ci/known-flakes.txt" 2>&1)
check 'every entry in ci/known-flakes.txt has an owner and a ticket' 0 "$?"
printf '%s  # owner=ci-steward\n' "$FLAKE" >"$tmp/bad-list.txt"
out=$(bash "$SCRIPT" check-list "$tmp/bad-list.txt" 2>&1)
check 'check-list refuses an entry with no ticket' 1 "$?"
printf 'apps/x/src/a.ts  # owner=x ticket=DOR-1\n' >"$tmp/bad-list.txt"
out=$(bash "$SCRIPT" check-list "$tmp/bad-list.txt" 2>&1)
check 'check-list refuses a path that is not a test file' 1 "$?"

out=$(bash "$SCRIPT" check-job-list "$repo_root/ci/known-job-flakes.txt" 2>&1)
check 'every entry in ci/known-job-flakes.txt has a known job, an owner and a ticket' 0 "$?"
printf 'codex-sandbox\t%s\towner=ci-steward\n' "$SIG" >"$tmp/bad-list.txt"
out=$(bash "$SCRIPT" check-job-list "$tmp/bad-list.txt" 2>&1)
check 'check-job-list refuses an entry with no ticket' 1 "$?"
printf 'test-binary\t%s\towner=x ticket=DOR-1\n' "$SIG" >"$tmp/bad-list.txt"
out=$(bash "$SCRIPT" check-job-list "$tmp/bad-list.txt" 2>&1)
check 'check-job-list refuses a job the script does not name' 1 "$?"
printf 'codex-sandbox\tENOENT\towner=x ticket=DOR-1\n' >"$tmp/bad-list.txt"
out=$(bash "$SCRIPT" check-job-list "$tmp/bad-list.txt" 2>&1)
check 'check-job-list refuses a signature under 20 characters' 1 "$?"
printf 'codex-sandbox  %s  owner=x ticket=DOR-1\n' "$SIG" >"$tmp/bad-list.txt"
out=$(bash "$SCRIPT" check-job-list "$tmp/bad-list.txt" 2>&1)
check 'check-job-list refuses fields not separated by tabs' 1 "$?"

# --- the live path, against a stubbed gh -------------------------------------

stub=$tmp/gh-stub.sh
cat >"$stub" <<'STUB'
#!/usr/bin/env bash
# Answers from $GH_FIX; logs each call to $GH_FIX/calls.
printf '%s\n' "$*" >>"$GH_FIX/calls"
args=("$@")
[ "${args[0]}" = api ] || exit 1
method=GET; path=''; jqf=''
i=1
while [ $i -lt ${#args[@]} ]; do
  case ${args[$i]} in
    -X) method=${args[$((i + 1))]}; i=$((i + 2)) ;;
    --jq) jqf=${args[$((i + 1))]}; i=$((i + 2)) ;;
    --allow-escape-sequences) i=$((i + 1)) ;;
    *) path=${args[$i]}; i=$((i + 1)) ;;
  esac
done
if [ "$method" = POST ]; then
  [ -f "$GH_FIX/post-fails" ] && exit 1
  echo '{}'; exit 0
fi
case $path in
  */actions/runs/101) f=run.json ;;
  */actions/runs/101/jobs*) f=jobs.json ;;
  */actions/workflows/55/runs*) f=head-runs.json ;;
  */pulls/7) f=pr.json ;;
  */actions/jobs/*/logs) f=logs/${path%/logs}; f=logs/${f##*/}.log ;;
  */check-runs/30/annotations*) f=annotations.json ;;
  *) exit 1 ;;
esac
[ -f "$GH_FIX/$f" ] || exit 1
# <file>.later, when present, answers every read after the first: what a
# re-read sees after something changed in between.
if [ -f "$GH_FIX/$f.later" ]; then
  if [ -f "$GH_FIX/$f.seen" ]; then f=$f.later; else touch "$GH_FIX/$f.seen"; fi
fi
if [ -n "$jqf" ]; then jq -r "$jqf" "$GH_FIX/$f"; else cat "$GH_FIX/$f"; fi
STUB
chmod +x "$stub"
live() { # dir, args...
  local d=$1
  shift
  : >"$d/calls"
  out=$(env GH="$stub" GH_FIX="$d" REPO=acme/widgets FLAKES="$d/known-flakes.txt" \
    JOB_FLAKES="$d/known-job-flakes.txt" bash "$SCRIPT" run "$@" 2>&1)
}
posts() { grep -c '^api -X POST' "$1/calls" | tr -d ' '; }

d=$(case_dir live-rerun)
live "$d" 101
check 'live: a listed flake is re-run' 1 "$(posts "$d")"
check 'live: the rerun hits rerun-failed-jobs' yes "$(has "$(cat "$d/calls")" 'api -X POST repos/acme/widgets/actions/runs/101/rerun-failed-jobs')"
check 'live: it says so' yes "$(has "$out" "flake-rerun run=101 head=$HEAD rerun requested")"
check 'live: logs are read with escapes allowed' yes "$(has "$(cat "$d/calls")" 'api --allow-escape-sequences repos/acme/widgets/actions/jobs/3/logs')"

d=$(case_dir live-dry)
live "$d" 101 --dry-run
check 'live: a dry run re-runs nothing' 0 "$(posts "$d")"
check 'live: a dry run says what it would do' yes "$(has "$out" 'verdict=RERUN reason=known-flake')"

d=$(case_dir live-skip)
edit "$d/jobs.json" '(.jobs[] | select(.id == 3) | .steps[0].conclusion) = "failure"'
live "$d" 101
check 'live: a skip re-runs nothing' 0 "$(posts "$d")"
check 'live: a skip reads no log' no "$(has "$(cat "$d/calls")" '/logs')"

d=$(case_dir live-refused)
touch "$d/post-fails"
live "$d" 101
rc=$?
check 'live: a refused rerun is a fixed-shape warning' yes "$(has "$out" "::warning title=flake-rerun::rerun failed run=101 head=$HEAD")"
check 'live: a refused rerun still exits 0' 0 "$rc"

# The verdict is made on the first reads; the re-reads just before acting see
# what changed since.
d=$(case_dir live-raced)
jq '.run_attempt = 2' "$d/run.json" >"$d/run.json.later"
live "$d" 101
check 'live: a run re-run by someone else since the reads is left alone' 0 "$(posts "$d")"
check 'live: and says why' yes "$(has "$out" 'reason=run-changed')"

d=$(case_dir live-pushed)
jq '.head.sha = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"' "$d/pr.json" >"$d/pr.json.later"
live "$d" 101
check 'live: a push to the pull request since the reads: left alone' 0 "$(posts "$d")"
check 'live: and says why' yes "$(has "$out" 'reason=pr-changed')"

d=$(case_dir live-sibling)
jq --arg h "$HEAD" '.workflow_runs += [{id: 102, workflow_id: 55, head_sha: $h, run_attempt: 2}]' \
  "$d/head-runs.json" >"$d/head-runs.json.later"
live "$d" 101
check 'live: another run for the head was re-run since the reads: left alone' 0 "$(posts "$d")"
check 'live: and says why' yes "$(has "$out" 'reason=head-changed')"

d=$(codex_dir live-codex)
live "$d" 101
check 'live: a listed codex-sandbox signature is re-run' 1 "$(posts "$d")"
check 'live: its log is read' yes "$(has "$(cat "$d/calls")" 'api --allow-escape-sequences repos/acme/widgets/actions/jobs/20/logs')"
check 'live: and it says why' yes "$(has "$out" 'verdict=RERUN reason=known-job-flake')"

d=$(codex_dir live-codex-unlisted)
codex_log | grep -vF "$SIG" >"$d/logs/20.log"
live "$d" 101
check 'live: codex-sandbox with no listed signature is not re-run' 0 "$(posts "$d")"

d=$(timeout_dir live-timeout)
live "$d" 101
check 'live: a checkout timeout re-runs that one job, nothing else' \
  'api -X POST repos/acme/widgets/actions/jobs/30/rerun' "$(grep '^api -X POST' "$d/calls")"
check 'live: and it says why' yes "$(has "$out" 'verdict=RERUN reason=checkout-timeout')"
check 'live: in the usual words' yes "$(has "$out" "flake-rerun run=101 head=$HEAD rerun requested")"
check 'live: and reads no log' no "$(has "$(cat "$d/calls")" '/logs')"

d=$(timeout_dir live-timeout-dry)
live "$d" 101 --dry-run
check 'live: a checkout timeout in a dry run re-runs nothing' 0 "$(posts "$d")"

d=$(timeout_dir live-timeout-unreadable)
rm -f "$d/annotations.json"
live "$d" 101
check 'live: annotations GitHub refuses: skip' yes "$(has "$out" 'verdict=SKIP reason=unreadable-annotations')"
check 'live: and not re-run' 0 "$(posts "$d")"

d=$(timeout_dir live-timeout-raced)
jq '.run_attempt = 2' "$d/run.json" >"$d/run.json.later"
live "$d" 101
check 'live: a checkout timeout re-run by someone else since the reads: left alone' 0 "$(posts "$d")"

d=$(case_dir live-down)
rm -f "$d/run.json" "$d/jobs.json"
live "$d" 101
rc=$?
check 'live: GitHub unreadable is a skip' yes "$(has "$out" 'verdict=SKIP reason=unreadable-run')"
check 'live: and exits 0' 0 "$rc"

out=$(env GH="$stub" GH_FIX="$tmp" REPO=acme/widgets bash "$SCRIPT" run '1;rm' 2>&1)
check 'live: a run id that is not a number is refused' yes "$(has "$out" 'reason=bad-run-id')"

# --- the sweep, against a stubbed gh -----------------------------------------
#
# A sweep folder holds many pull requests and runs: pulls-<page>.json, and per
# head, run, job and pull request a file of its own. The same `run` path judges
# each run the sweep picks, so these pin only what the sweep adds: which pull
# requests and which run it picks, the cap, and once per head across both legs.

sweep_stub=$tmp/gh-sweep-stub.sh
cat >"$sweep_stub" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$GH_FIX/calls"
args=("$@")
[ "${args[0]}" = api ] || exit 1
method=GET; path=''; jqf=''
i=1
while [ $i -lt ${#args[@]} ]; do
  case ${args[$i]} in
    -X) method=${args[$((i + 1))]}; i=$((i + 2)) ;;
    --jq) jqf=${args[$((i + 1))]}; i=$((i + 2)) ;;
    --allow-escape-sequences) i=$((i + 1)) ;;
    *) path=${args[$i]}; i=$((i + 1)) ;;
  esac
done
if [ "$method" = POST ]; then echo '{}'; exit 0; fi
case $path in
  */pulls\?*) f=pulls-${path##*page=}.json ;;
  */pulls/*) f=prs/${path##*/}.json ;;
  */actions/workflows/*/runs\?head_sha=*) h=${path#*head_sha=}; f=heads/${h%%&*}.json ;;
  */actions/runs/*/jobs*) id=${path%/jobs*}; f=jobs/${id##*/}.json ;;
  */actions/runs/*) f=runs/${path##*/}.json ;;
  */actions/jobs/*/logs) id=${path%/logs}; f=logs/${id##*/}.log ;;
  */check-runs/*/annotations*) id=${path%/annotations*}; f=notes/${id##*/}.json ;;
  *) exit 1 ;;
esac
[ -f "$GH_FIX/$f" ] || exit 1
if [ -n "$jqf" ]; then jq -r "$jqf" "$GH_FIX/$f"; else cat "$GH_FIX/$f"; fi
STUB
chmod +x "$sweep_stub"

NOW=$(jq -n '"2026-12-23T18:00:00Z" | fromdateiso8601')
SETTLED=2026-12-23T16:15:00Z
h() { printf '%040x' "$1"; }

sweep_dir() {
  local d=$tmp/$1
  mkdir -p "$d/heads" "$d/runs" "$d/jobs" "$d/prs" "$d/logs"
  echo '[]' >"$d/pulls-1.json"
  printf '%s  # owner=ci-steward ticket=DOR-5098\n' "$FLAKE" >"$d/known-flakes.txt"
  echo "$d"
}
add_pr() { # dir, number, head, [jq edit]
  local d=$1
  jq --argjson n "$2" --arg head "$3" '. + [{number: $n, state: "open", draft: false,
      base: {ref: "main"}, head: {sha: $head, repo: {full_name: "acme/widgets"}}, labels: []}
      | '"${4:-.}"']' "$d/pulls-1.json" >"$d/pulls.new" && mv "$d/pulls.new" "$d/pulls-1.json"
  jq -n --argjson n "$2" --arg head "$3" '{number: $n, state: "open",
    head: {sha: $head, repo: {full_name: "acme/widgets"}}}' >"$d/prs/$2.json"
}
add_run() { # dir, run id, pr, head, [attempt], [conclusion], [status], [updated], [log: flake|real]
  local d=$1 id=$2 pr=$3 head=$4 attempt=${5:-1} concl=${6:-failure} status=${7:-completed}
  local updated=${8:-$SETTLED} log=${9:-flake}
  local shard=$((id * 10 + 3)) fanin=$((id * 10 + 9))
  jq -n --argjson id "$id" --argjson pr "$pr" --arg head "$head" --argjson a "$attempt" \
    --arg c "$concl" --arg s "$status" --arg u "$updated" '{
    id: $id, workflow_id: 55, path: ".github/workflows/test.yml", event: "pull_request",
    status: $s, conclusion: $c, run_attempt: $a, head_sha: $head, updated_at: $u,
    repository: {full_name: "acme/widgets"}, head_repository: {full_name: "acme/widgets"},
    pull_requests: [{number: $pr}]}' >"$d/runs/$id.json"
  [ -f "$d/heads/$head.json" ] || echo '{"total_count": 0, "workflow_runs": []}' >"$d/heads/$head.json"
  jq --slurpfile r "$d/runs/$id.json" '.workflow_runs += $r | .total_count = (.workflow_runs | length)' \
    "$d/heads/$head.json" >"$d/heads/$head.new" && mv "$d/heads/$head.new" "$d/heads/$head.json"
  jobs_json | jq --argjson s "$shard" --argjson f "$fanin" \
    '(.jobs[] | select(.id == 3) | .id) = $s | (.jobs[] | select(.id == 9) | .id) = $f' >"$d/jobs/$id.json"
  if [ "$log" = flake ]; then
    flake_log >"$d/logs/$shard.log"
  else
    { vitest_run apps/server server src/routes/__tests__/rooms.test.ts; printf 'Failed:    @dorkos/server#test\n'; } >"$d/logs/$shard.log"
  fi
}
sweep() { # dir, args...; SWEEP_MAX / SWEEP_JUDGE_MAX pass through
  local d=$1
  shift
  : >"$d/calls"
  out=$(env GH="$sweep_stub" GH_FIX="$d" REPO=acme/widgets FLAKES="$d/known-flakes.txt" NOW_EPOCH="$NOW" \
    ${SWEEP_MAX:+SWEEP_MAX=$SWEEP_MAX} ${SWEEP_JUDGE_MAX:+SWEEP_JUDGE_MAX=$SWEEP_JUDGE_MAX} \
    bash "$SCRIPT" sweep "$@" 2>&1)
}
reason_for() { # pr number: the reason on its sweep or verdict line
  sed -n "s/.* pr=$1 .*reason=\([a-z_-]*\).*/\1/p" <<<"$out" | head -n1
}
posted() { grep '^api -X POST' "$1/calls" | sed 's|.*/runs/\([0-9]*\)/rerun-failed-jobs|\1|' | tr '\n' ' ' | sed 's/ $//'; }

# One sweep over every case, the pull requests listed out of order.
d=$(sweep_dir sweep-main)
add_pr "$d" 13 "$(h 13)"
add_pr "$d" 7 "$(h 7)"
add_pr "$d" 9 "$(h 9)" '.draft = true'
add_pr "$d" 6 "$(h 6)"
add_pr "$d" 8 "$(h 8)"
add_pr "$d" 10 "$(h 10)" '.labels = [{name: "Hold"}]'
add_pr "$d" 11 "$(h 11)" '.head.repo.full_name = "someone/widgets"'
add_pr "$d" 12 "$(h 12)"
add_pr "$d" 14 "$(h 14)"
add_pr "$d" 15 "$(h 15)"
add_pr "$d" 16 "$(h 16)"
add_pr "$d" 17 "$(h 17)" '.labels = [{name: "holdover"}]'
add_run "$d" 61 6 "$(h 6)" 1 failure completed "$SETTLED" real
add_run "$d" 71 7 "$(h 7)"
# PR 8 failed on a flake at an older head; its current head has no run yet.
add_run "$d" 81 8 "$(h 80)"
cp "$d/heads/$(h 80).json" "$d/heads/$(h 8).json"
add_run "$d" 91 9 "$(h 9)"
add_run "$d" 101 10 "$(h 10)"
add_run "$d" 111 11 "$(h 11)"
# PR 12: the event leg already re-ran its run (attempt 2, failed again).
add_run "$d" 121 12 "$(h 12)" 2
# PR 13: an older run at the head was re-run; the newest one failed on a flake.
add_run "$d" 131 13 "$(h 13)" 2 success
add_run "$d" 132 13 "$(h 13)"
add_run "$d" 141 14 "$(h 14)" 1 success
add_run "$d" 151 15 "$(h 15)" 1 '' in_progress
add_run "$d" 161 16 "$(h 16)" 1 failure completed 2026-12-23T17:55:00Z
add_run "$d" 171 17 "$(h 17)"
sweep "$d"
rc=$?
check 'sweep: only the flake-only PR at its current head is re-run' '71 171' "$(posted "$d")"
check 'sweep: it says so' yes "$(has "$out" "flake-rerun run=71 head=$(h 7) rerun requested")"
check 'sweep: an unlisted failure stays red' unlisted-failure "$(reason_for 6)"
check 'sweep: a failed run at an old head is not the current head' no-run "$(reason_for 8)"
check 'sweep: a draft is left alone' draft "$(reason_for 9)"
check 'sweep: a held PR is left alone, any case' held "$(reason_for 10)"
check 'sweep: a label that only contains "hold" is not a hold' RERUN \
  "$(sed -n 's/.* pr=17 .*verdict=\([A-Z]*\).*/\1/p' <<<"$out")"
check 'sweep: a fork is left alone' fork "$(reason_for 11)"
check 'sweep: a run the event leg re-ran is not re-run again' already-rerun "$(reason_for 12)"
check 'sweep: a head with any re-run run is not re-run again' head-already-rerun "$(reason_for 13)"
check 'sweep: a green run is left alone' not-failed "$(reason_for 14)"
check 'sweep: a running run is left alone' run-pending "$(reason_for 15)"
check 'sweep: a failure under ten minutes old is the event leg'"'"'s' too-fresh "$(reason_for 16)"
check 'sweep: draft, held and fork heads are never read' no \
  "$(grep -qE "head_sha=($(h 9)|$(h 10)|$(h 11))" "$d/calls" && echo yes || echo no)"
check 'sweep: lowest PR number first' '6 7 8 9 10 11 12 13 14 15 16 17' \
  "$(grep -oE '^flake-rerun (sweep )?(run=[0-9]+ head=[0-9a-f]+ )?pr=[0-9]+ ' <<<"$out" | sed 's/.*pr=//' | tr -d ' ' | tr '\n' ' ' | sed 's/ $//')"
check 'sweep: the summary line' yes "$(has "$out" 'flake-rerun sweep open=12 judged=5 rerun=2 dry=false')"
check 'sweep: exits 0' 0 "$rc"

sweep "$d" --dry-run
check 'sweep: a dry run re-runs nothing' '' "$(posted "$d")"
check 'sweep: a dry run says what it would do' yes "$(has "$out" "flake-rerun run=71 head=$(h 7) dry run: nothing re-run")"
check 'sweep: and counts it' yes "$(has "$out" 'flake-rerun sweep open=12 judged=5 rerun=2 dry=true')"

# Once per head across both legs: after the sweep re-ran run 71, the event leg
# leaves that run, and any other run at the head, alone.
edit "$d/runs/71.json" '.run_attempt = 2'
edit "$d/heads/$(h 7).json" '.workflow_runs[0].run_attempt = 2'
add_run "$d" 72 7 "$(h 7)"
edit "$d/heads/$(h 7).json" '.workflow_runs[0].run_attempt = 2'
: >"$d/calls"
out=$(env GH="$sweep_stub" GH_FIX="$d" REPO=acme/widgets FLAKES="$d/known-flakes.txt" bash "$SCRIPT" run 71 2>&1)
check 'event leg: a run the sweep re-ran is not re-run again' yes "$(has "$out" 'verdict=SKIP reason=already-rerun')"
out=$(env GH="$sweep_stub" GH_FIX="$d" REPO=acme/widgets FLAKES="$d/known-flakes.txt" bash "$SCRIPT" run 72 2>&1)
check 'event leg: another run at a head the sweep re-ran is not re-run' yes "$(has "$out" 'verdict=SKIP reason=head-already-rerun')"
check 'event leg: neither posted' '' "$(posted "$d")"

# Cancelled runs are the sweep's too: PR 61 timed out behind a slow checkout, PR
# 62 was cancelled by hand, PR 63 timed out minutes ago.
d=$(sweep_dir sweep-timeout)
mkdir -p "$d/notes"
for n in 61 62 63; do
  add_pr "$d" "$n" "$(h "$n")"
  add_run "$d" "${n}1" "$n" "$(h "$n")" 1 cancelled completed \
    "$([ "$n" = 63 ] && echo 2026-12-23T17:55:00Z || echo "$SETTLED")"
  timeout_jobs_json | jq --argjson s "${n}30" '(.jobs[] | select(.id == 30) | .id) = $s' >"$d/jobs/${n}1.json"
  timeout_note >"$d/notes/${n}30.json"
done
echo '[]' >"$d/notes/6230.json"
sweep "$d"
check 'sweep: a cancelled run that timed out behind its checkout is picked up, once' \
  'api -X POST repos/acme/widgets/actions/jobs/6130/rerun' "$(grep '^api -X POST' "$d/calls")"
check 'sweep: a run cancelled by hand is left alone' not-timed-out "$(reason_for 62)"
check 'sweep: a fresh cancelled run is the event leg'"'"'s' too-fresh "$(reason_for 63)"
check 'sweep: it counts as one re-run' yes "$(has "$out" 'flake-rerun sweep open=3 judged=2 rerun=1 dry=false')"

d=$(sweep_dir sweep-cap)
for n in 23 21 22; do
  add_pr "$d" "$n" "$(h "$n")"
  add_run "$d" "${n}1" "$n" "$(h "$n")"
done
SWEEP_MAX=2 sweep "$d"
check 'sweep: at most SWEEP_MAX re-runs, lowest numbers first' '211 221' "$(posted "$d")"
check 'sweep: the rest wait for the next sweep' cap "$(reason_for 23)"

d=$(sweep_dir sweep-judge-cap)
add_pr "$d" 31 "$(h 31)"
add_run "$d" 311 31 "$(h 31)" 1 failure completed "$SETTLED" real
add_pr "$d" 32 "$(h 32)"
add_run "$d" 321 32 "$(h 32)"
SWEEP_JUDGE_MAX=1 sweep "$d"
check 'sweep: at most SWEEP_JUDGE_MAX runs judged' cap "$(reason_for 32)"
check 'sweep: and nothing past it is re-run' '' "$(posted "$d")"

d=$(sweep_dir sweep-mismatch)
add_pr "$d" 41 "$(h 41)"
add_run "$d" 411 42 "$(h 41)"
sweep "$d"
check 'sweep: a run that names another PR is left alone' pr-mismatch "$(reason_for 42)"
check 'sweep: and not re-run' '' "$(posted "$d")"

d=$(sweep_dir sweep-down)
echo 'HTTP 502' >"$d/pulls-1.json"
sweep "$d"
rc=$?
check 'sweep: an unreadable PR list is one skip line' 'flake-rerun sweep pr=- head=- verdict=SKIP reason=unreadable-prs' "$out"
check 'sweep: and reads nothing else' 1 "$(wc -l <"$d/calls" | tr -d ' ')"
check 'sweep: and exits 0' 0 "$rc"

d=$(sweep_dir sweep-runs-down)
add_pr "$d" 51 "$(h 51)"
sweep "$d"
check 'sweep: an unreadable run list for a head: skip' unreadable-runs "$(reason_for 51)"

out=$(env GH="$sweep_stub" GH_FIX="$tmp" REPO='acme/widgets;x' bash "$SCRIPT" sweep 2>&1)
check 'sweep: a bad repository name is refused' yes "$(has "$out" 'reason=no-repo')"

check 'sweep: the hold labels are queue-reentry.sh'"'"'s, verbatim' \
  "$(grep -m1 '^HOLD_LABELS=' "$repo_root/scripts/queue-reentry.sh")" \
  "$(grep -m1 '^HOLD_LABELS=' "$SCRIPT")"

echo "flake-rerun fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
