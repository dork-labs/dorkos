#!/usr/bin/env bash
# Fixture suite for scripts/flake-rerun.sh, which re-runs a pull request's
# failed test shards once when every failure is on ci/known-flakes.txt
# (.github/workflows/queue-flake-rerun.yml).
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
  out=$(env GH="$stub" GH_FIX="$d" REPO=acme/widgets FLAKES="$d/known-flakes.txt" bash "$SCRIPT" run "$@" 2>&1)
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

d=$(case_dir live-down)
rm -f "$d/run.json" "$d/jobs.json"
live "$d" 101
rc=$?
check 'live: GitHub unreadable is a skip' yes "$(has "$out" 'verdict=SKIP reason=unreadable-run')"
check 'live: and exits 0' 0 "$rc"

out=$(env GH="$stub" GH_FIX="$tmp" REPO=acme/widgets bash "$SCRIPT" run '1;rm' 2>&1)
check 'live: a run id that is not a number is refused' yes "$(has "$out" 'reason=bad-run-id')"

echo "flake-rerun fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
