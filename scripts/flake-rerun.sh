#!/usr/bin/env bash
# Re-runs a pull request's failed test shards once, when every failure in its
# `test` run is a test file on the known-flake list (DOR-5098), or when its one
# lost shard ran out of time behind a slow checkout (CHECKOUT TIMEOUTS, below).
#
# Why this exists: a pull request whose only red is a known flaky test had no
# way back to green. Agents may not re-run jobs, push empty commits or merge
# main to refresh a pull request (no local agent touches an open PR), and
# queue-reentry only handles the merge queue. On 2026-12-23 #6119 sat red for
# about 8 hours on stock-native-exit.test.ts alone, a test its change did not
# touch; #6062 hit the same test that morning.
#
# .github/workflows/queue-flake-rerun.yml runs `run <run id>` from main's copy
# when a `test` run for a pull request fails or is cancelled, and `sweep` on a schedule (THE
# SWEEP, below). It reads only the GitHub API and
# main's ci/known-flakes.txt; nothing from the pull request is checked out or
# run. The run is re-run (`POST .../actions/runs/<id>/rerun-failed-jobs`, which
# re-runs the failed jobs and the `test` fan-in after them) only when all of
# these hold, checked in this order:
#   - the run is a `pull_request` run of .github/workflows/test.yml, completed
#     with conclusion `failure` or `cancelled`       else SKIP not-a-pr-run,
#                                                    not-test-workflow, not-failed
#   - its head is a branch of this repository        else SKIP fork
#   - this is the run's first attempt, and no run of this workflow for the
#     head was ever re-run (by anyone)               else SKIP already-rerun,
#                                                    head-already-rerun
#   - it names one open pull request whose head is still the run's head
#                                                    else SKIP no-pr, pr-closed,
#                                                    head-moved
#   - no job was cancelled (one that was goes to CHECKOUT TIMEOUTS, below, and
#     a cancelled run with no cancelled job is       SKIP run-cancelled)
#   - every job finished success, skipped or failure, and every failed job is
#     a `test-shard (k/n)` job whose failed step runs the suites, a job on the
#     JOB FLAKES table below failed at exactly its one step, or the `test`
#     fan-in failing only at "Require all shards green" (when a shard failed)
#     or only at that job's roll-up step (when no shard failed)
#                                                    else SKIP job-<conclusion>,
#                                                    other-job-failed,
#                                                    other-step-failed,
#                                                    no-failed-shard
#   - each failed shard's log names its failing test files, unambiguously
#     (every "FAIL" line parses; the vitest summaries count exactly those files;
#     every vitest run that started printed a summary; no unhandled error; every
#     package the runner reported failed has a FAIL line)
#                                                    else SKIP unreadable-log,
#                                                    unparseable-log,
#                                                    no-failing-test
#   - every one of those files is on the list        else SKIP unlisted-failure
#   - each failed JOB FLAKES job's log contains, as a fixed string, one of the
#     signatures main's ci/known-job-flakes.txt lists for that job
#                                                    else SKIP unreadable-log,
#                                                    unlisted-job-failure
# Then RERUN known-flake (shards only) or RERUN known-job-flake (a listed job).
# So a pull request gets at most one automatic retry per head, and only for a
# failure the lists or the rule below explain. Any input that cannot be read is
# a SKIP.
#
# CHECKOUT TIMEOUTS. GitHub ends a job that hits its time limit as `cancelled`,
# the same word it uses for a run a newer one replaced or a person stopped, and
# the run is then `cancelled` too. On 2026-12-26 a shard of #6258 spent 548
# seconds in its checkout step (5 to 18 is normal), ran out of its 45 minutes,
# and the pull request stayed red (run 51872268428). After the run, head and
# pull request checks above, such a run is RERUN checkout-timeout only when:
#   - exactly one job was cancelled and it is a `test-shard (k/n)` job; the
#     `test` fan-in failed, only at "Require all shards green"; every other job
#     is success or skipped                          else SKIP job-<conclusion>
#   - no step of that shard failed                   else SKIP other-step-failed
#   - its one "Run actions/checkout" step finished, and took at least
#     CHECKOUT_SLOW_SECONDS (180). A shard that timed out after a normal
#     checkout stays red: its tests may really be slow or hung
#                                                    else SKIP unreadable-checkout,
#                                                    checkout-normal
#   - GitHub left its time-limit annotation on the job, which a replaced or
#     hand-cancelled run never has                   else SKIP unreadable-annotations,
#                                                    not-timed-out
# Then that one job is re-run (`POST .../actions/jobs/<job id>/rerun`, which
# re-runs the job and the jobs that depend on it, so the fan-in too). GitHub
# documents rerun-failed-jobs for failed jobs only, so it is not used here. No
# log is read. Reading annotations needs no permission on a public repository;
# on a private one it would need `checks: read`, and without it this is a SKIP.
#
# JOB FLAKES. A few jobs other than the shards fail on known races that no test
# file names (codex-sandbox: a Codex policy check stats a /tmp/.git another
# binary test creates and removes). Those jobs are named in job_flake_step and
# job_flake_fanin_step below, each with the one step it may fail at and the one
# `test` fan-in step that reports it; ci/known-job-flakes.txt then lists, per
# job, the log lines that explain the failure. A job not in the table is
# other-job-failed whatever the list says, so the list can never widen the set
# of jobs. Signatures are matched with grep -F, never as a pattern.
#
# The log reading is a heuristic over text the pull request's own tests print,
# not a proof: a test could print lines that look like a listed flake. That is
# acceptable only because the most it buys is one more run of the same code,
# which can turn nothing green that was not. Never hang a stronger decision
# (skipping a check, excusing a failure) on this parser.
#
# THE SWEEP. A pull request that went red on a flake before this existed, or
# whose `workflow_run` event was lost, gets no new event, so `sweep` (on the
# workflow's schedule) applies the same rule to the open pull requests. For
# each open pull request into main, lowest number first:
#   - not a draft, from a branch of this repository, carrying none of
#     queue-reentry.sh's hold labels (any case)    else SKIP draft, fork, held,
#                                                    base-not-main, unreadable-pr
#   - the latest `pull_request` run of test.yml at its CURRENT head finished
#     with conclusion `failure` or `cancelled` at least SWEEP_SETTLE_SECONDS ago
#     (600; a fresh one is the event's to judge)     else SKIP no-run,
#                                                    run-pending, not-failed,
#                                                    too-fresh, unreadable-runs
#   - then that run goes through `run` above, unchanged, with the pull request
#     it was found for: a run naming another one is SKIP pr-mismatch.
# At most SWEEP_MAX (5) re-runs and SWEEP_JUDGE_MAX (20) runs judged per sweep;
# the rest are SKIP cap. A run re-run by either path has run_attempt 2, so the
# other path's `already-rerun` / `head-already-rerun` check sees it: once per
# head holds across both. Two judgements of one run racing to the POST cannot
# both re-run it: GitHub refuses a re-run of a run that is not completed.
# An unreadable pull-request list is one SKIP line and nothing else.
#
# Every verdict is one fixed-shape line:
#   flake-rerun run=<id> head=<sha> pr=<n> verdict=RERUN|SKIP reason=<word>
# then `flake-rerun run=<id> head=<sha> rerun requested`, or on a refusal
#   ::warning title=flake-rerun::rerun failed run=<id> head=<sha>
# The sweep adds, per pull request it does not judge,
#   flake-rerun sweep pr=<n> head=<sha> verdict=SKIP reason=<word>
# and ends with `flake-rerun sweep open=<n> judged=<n> rerun=<n> dry=<bool>`.
# It never exits non-zero on the live path. Nothing from a log is printed
# except test paths that match a strict character set.
#
# Usage:
#   flake-rerun.sh run <run id> [--dry-run]   live: GH_TOKEN, REPO; FLAKES
#                                             (default ci/known-flakes.txt),
#                                             JOB_FLAKES (default
#                                             ci/known-job-flakes.txt)
#   flake-rerun.sh sweep [--dry-run]          the same, over every open pull
#                                             request; SWEEP_MAX, SWEEP_JUDGE_MAX,
#                                             NOW_EPOCH (fixtures only)
#   flake-rerun.sh verdict <dir>              the decision over saved inputs:
#     <dir>/run.json        GET actions/runs/<id>
#     <dir>/jobs.json       GET actions/runs/<id>/jobs
#     <dir>/head-runs.json  GET actions/workflows/<wf>/runs?head_sha=<sha>
#     <dir>/pr.json         GET pulls/<n>
#     <dir>/known-flakes.txt
#     <dir>/known-job-flakes.txt
#     <dir>/logs/<job id>.log  GET actions/jobs/<job id>/logs, failed shards
#                              and failed JOB FLAKES jobs only
#     <dir>/annotations.json   GET check-runs/<job id>/annotations, the one
#                              cancelled shard of a CHECKOUT TIMEOUT only
#   flake-rerun.sh files <log>                the failing test files a shard log
#                                             names, as `<label><TAB><path>`
#   flake-rerun.sh check-list <file>          exit 1 on any entry with no owner
#                                             or ticket
#   flake-rerun.sh check-job-list <file>      the same for ci/known-job-flakes.txt
# Fixtures: scripts/test-flake-rerun.sh. Ledger: ci/ledger/*-flake-rerun.md
# and ci/ledger/*-checkout-timeout-retry.md.

set -uo pipefail

GH=${GH:-gh}
export LC_ALL=C
work_root=''
trap '[ -z "$work_root" ] || rm -rf "$work_root"' EXIT

test_path_re='^[A-Za-z0-9._@+/-]+\.(test|spec)\.(ts|tsx|js|jsx|mts|cts|mjs|cjs)$'
shard_job_re='^test-shard \([1-9][0-9]*/[1-9][0-9]*\)$'
# The shard steps that run suites (test.yml): the PR leg, the full sweep and the
# text-only lane. A failure in any other step (install, build, a proof) is not
# a test failure and is never retried.
suite_step_re="^(Run the affected packages' test suites|Run every package's test suite|Run the tests a text-only change can reach)( \\(shard [0-9]+/[0-9]+\\))?$"

# JOB FLAKES: the jobs of test.yml other than the shards that may be re-run on
# a listed log signature, the one step each may fail at, and the one step of
# the `test` fan-in that reports it. Exit 1 for any other job.
job_flake_step() {
  case $1 in
    codex-sandbox) echo 'Run the real Codex binary and protected-file controls' ;;
    *) return 1 ;;
  esac
}
job_flake_fanin_step() {
  case $1 in
    codex-sandbox) echo 'Require the real Codex sandbox proof green' ;;
    *) return 1 ;;
  esac
}

# CHECKOUT TIMEOUTS: the checkout time, in seconds, from which a shard's timeout
# is put down to its checkout, and the start of GitHub's own annotation on a job
# it ended at its time limit (review-redispatch.yml matches the same words).
CHECKOUT_SLOW_SECONDS=180
TIME_LIMIT_NOTE='The job has exceeded the maximum execution time of '

# What the cancelled jobs of a run are. Prints "none", "timeout <job id>" (one
# cancelled shard behind a slow checkout, nothing else wrong; the annotation is
# still to be read), or a SKIP reason.
# shellcheck disable=SC2016  # jq variables
CANCELLED_DEF='
  def secs: try fromdateiso8601 catch null;
  def cancelled_shard($shard; $slow):
    [.jobs[] | select(.conclusion == "cancelled")] as $c
    | [.jobs[] | select(.conclusion | IN("success", "skipped", "cancelled") | not)] as $bad
    | if ($c | length) == 0 then "none"
      elif ($c | length) > 1 or (($c[0].name // "") | test($shard) | not)
        or ($bad | length) != 1 or $bad[0].name != "test" or $bad[0].conclusion != "failure"
        or [$bad[0].steps[]? | select(.conclusion == "failure") | .name] != ["Require all shards green"]
      then "job-cancelled"
      elif ($c[0].id | type) != "number" then "unreadable-jobs"
      elif any($c[0].steps[]?; .conclusion == "failure") then "other-step-failed"
      else [$c[0].steps[]? | select((.name // "") | startswith("Run actions/checkout"))] as $co
        | ($co[0].started_at | secs) as $from | ($co[0].completed_at | secs) as $to
        | if ($co | length) != 1 or $co[0].status != "completed" or $from == null or $to == null
          then "unreadable-checkout"
          elif $to - $from < $slow then "checkout-normal"
          else "timeout \($c[0].id)" end
      end;
'

# The signatures ci/known-job-flakes.txt lists for one job, one per line: lines
# of exactly `<job><TAB><signature><TAB><owner=… ticket=…>`, the job on the
# table above, the signature 20 to 200 printable characters with no leading or
# trailing space. Anything else is ignored, so a bad line can never widen it.
job_list_entries() { # file, [job: only its signatures]
  local file=$1 want=${2:-} line job sig meta extra
  while IFS= read -r line || [ -n "$line" ]; do
    line=${line%$'\r'}
    [[ $line =~ ^[[:space:]]*(#|$) ]] && continue
    IFS=$'\t' read -r job sig meta extra <<<"$line"
    [ -z "$extra" ] && [ "$line" = "$job"$'\t'"$sig"$'\t'"$meta" ] || continue
    job_flake_step "$job" >/dev/null || continue
    [ -z "$want" ] || [ "$job" = "$want" ] || continue
    [[ $sig =~ ^[[:print:]]{20,200}$ && $sig != [[:space:]]* && $sig != *[[:space:]] ]] || continue
    [[ $meta =~ (^|[[:space:]])owner=[^[:space:]]+ ]] || continue
    [[ $meta =~ (^|[[:space:]])ticket=[A-Z]+-[0-9]+([[:space:]]|$) ]] || continue
    printf '%s\n' "$sig"
  done <"$file"
}

check_job_list() {
  local file=$1 line bad=0 n=0 total=0
  [ -r "$file" ] || { echo "flake-rerun: cannot read $file" >&2; return 1; }
  while IFS= read -r line || [ -n "$line" ]; do
    n=$((n + 1))
    line=${line%$'\r'}
    [[ $line =~ ^[[:space:]]*(#|$) ]] && continue
    total=$((total + 1))
    if [ -z "$(job_list_entries <(printf '%s\n' "$line"))" ]; then
      echo "flake-rerun: $file:$n: not '<job><TAB><signature, 20-200 chars><TAB>owner=<who> ticket=<KEY-n>' for a job flake-rerun.sh knows" >&2
      bad=$((bad + 1))
    fi
  done <"$file"
  [ "$bad" -eq 0 ] || return 1
  echo "flake-rerun: $file: $total entr$([ "$total" -eq 1 ] && echo y || echo ies), each with a known job, an owner and a ticket"
}

# A job log without timestamps or colour codes.
clean_log() {
  sed -E \
    -e 's/\r$//' \
    -e 's/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z ?//' \
    -e $'s/\x1b\\[[0-9;?]*[A-Za-z]//g' \
    -e 's/\^\[\[[0-9;?]*[A-Za-z]//g' \
    "$1"
}

# Whether a failed JOB FLAKES job's log holds one of its listed signatures, as
# a fixed string. Exit 1 with a reason on stderr when not.
job_signature_listed() { # log, signatures (one per line)
  local log=$1 sigs=$2 sig
  [ -r "$log" ] && [ -s "$log" ] || { echo unreadable-log >&2; return 1; }
  # Cleaned to a file first: `grep -q` on a pipe would end it early, and
  # pipefail would read the writer's SIGPIPE as no match.
  clean_log "$log" >"$log.clean" 2>/dev/null || { echo unreadable-log >&2; return 1; }
  while IFS= read -r sig; do
    [ -n "$sig" ] || continue
    if grep -qF -e "$sig" "$log.clean"; then return 0; fi
  done <<<"$sigs"
  echo unlisted-job-failure >&2
  return 1
}

# The entries of a known-flake list that carry an owner and a ticket, one path
# per line. Anything else on a line is ignored, so a bad line can never widen it.
list_entries() {
  local line path rest
  while IFS= read -r line || [ -n "$line" ]; do
    line=${line%$'\r'}
    [[ $line =~ ^[[:space:]]*(#|$) ]] && continue
    path=${line%%#*}
    path=${path//[[:space:]]/}
    rest=${line#*#}
    [ "$rest" != "$line" ] || continue
    [[ $path =~ $test_path_re ]] || continue
    [[ $path != *..* && $path != /* ]] || continue
    [[ $rest =~ (^|[[:space:]])owner=[^[:space:]]+ ]] || continue
    [[ $rest =~ (^|[[:space:]])ticket=[A-Z]+-[0-9]+([[:space:]]|$) ]] || continue
    printf '%s\n' "$path"
  done <"$1"
}

check_list() {
  local file=$1 line bad=0 n=0 total=0
  [ -r "$file" ] || { echo "flake-rerun: cannot read $file" >&2; return 1; }
  while IFS= read -r line || [ -n "$line" ]; do
    n=$((n + 1))
    line=${line%$'\r'}
    [[ $line =~ ^[[:space:]]*(#|$) ]] && continue
    total=$((total + 1))
    if [ -z "$(list_entries <(printf '%s\n' "$line"))" ]; then
      echo "flake-rerun: $file:$n: not '<repo path to a test file>  # owner=<who> ticket=<KEY-n>'" >&2
      bad=$((bad + 1))
    fi
  done <"$file"
  [ "$bad" -eq 0 ] || return 1
  echo "flake-rerun: $file: $total entr$([ "$total" -eq 1 ] && echo y || echo ies), each with an owner and a ticket"
}

# The failing test files a shard's log names, as `<label>\t<path>`, sorted and
# unique; exit 1 with a reason on stderr when the log does not say so plainly.
# <label> is the vitest project name (or the turbo package), <path> is as
# vitest printed it (relative to that package).
failing_files() {
  local log=$1 line label path turbo_label rest
  local -a fails=() orchestrated=()
  local summaries=0 started=0 failed_files=0
  [ -r "$log" ] || { echo unreadable-log >&2; return 1; }

  # Timestamps and colour codes off (the API's log has raw escapes; `gh run
  # view` prints them as ^[), then only the lines that matter.
  while IFS= read -r line; do
    turbo_label=''
    if [[ $line =~ ^(@[A-Za-z0-9._-]+/)?([A-Za-z0-9._-]+):test:\ (.*)$ ]]; then
      turbo_label=${BASH_REMATCH[2]}
      line=${BASH_REMATCH[3]}
    fi
    if [[ $line =~ ^[[:space:]]*FAIL[[:space:]] ]]; then
      rest=${line#*FAIL}
      # ` FAIL  <project>  <path> > <test>` or ` FAIL  <path> > <test>`; a
      # failed suite ends in ` [ <path> ]` instead.
      label=''
      path=''
      if [[ $rest =~ ^[[:space:]]+([A-Za-z0-9._@-]+)[[:space:]]+([^[:space:]]+)([[:space:]]+([>]|[[]).*)?[[:space:]]*$ ]]; then
        label=${BASH_REMATCH[1]}
        path=${BASH_REMATCH[2]}
      fi
      if ! [[ $path =~ $test_path_re ]]; then
        label=$turbo_label
        path=''
        if [[ $rest =~ ^[[:space:]]+([^[:space:]]+)([[:space:]]+([>]|[[]).*)?[[:space:]]*$ ]]; then
          path=${BASH_REMATCH[1]}
        fi
      fi
      if ! [[ $path =~ $test_path_re ]]; then
        echo unparseable-log >&2
        return 1
      fi
      [[ $path != *..* ]] || { echo unparseable-log >&2; return 1; }
      fails+=("$label"$'\t'"$path")
    elif [[ $line =~ Test\ Files[[:space:]]+([0-9]+)\ failed ]]; then
      failed_files=$((failed_files + BASH_REMATCH[1]))
      summaries=$((summaries + 1))
    elif [[ $line =~ Test\ Files[[:space:]] || $line =~ No\ test\ files\ found ]]; then
      summaries=$((summaries + 1))
    elif [[ $line =~ ^[[:space:]]*RUN[[:space:]]+v[0-9] ]]; then
      started=$((started + 1))
    elif [[ $line =~ Unhandled\ (Error|Rejection) || $line =~ ^[[:space:]]*Errors[[:space:]]+[0-9]+\ error ||
      $line =~ [Ff]ailed\ to\ load\ config || $line =~ Startup\ Error ]]; then
      echo unparseable-log >&2
      return 1
    elif [[ $line =~ ^[[:space:]]*Failed:[[:space:]]+(.+)$ ]]; then
      # turbo's summary: `Failed:    @scope/a#test, @scope/b#test`
      local task tasks=()
      read -r -a tasks <<<"${BASH_REMATCH[1]//,/ }"
      for task in "${tasks[@]}"; do
        task=${task%%#*}
        orchestrated+=("${task##*/}")
      done
    elif [[ $line =~ pr-related-tests:\ failed\ in\ (.+)$ ]]; then
      local package packages=()
      read -r -a packages <<<"${BASH_REMATCH[1]}"
      for package in "${packages[@]}"; do orchestrated+=("${package##*/}"); done
    fi
  done < <(sed -E \
    -e 's/\r$//' \
    -e 's/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z ?//' \
    -e $'s/\x1b\\[[0-9;?]*[A-Za-z]//g' \
    -e 's/\^\[\[[0-9;?]*[A-Za-z]//g' \
    "$log" |
    grep -E 'FAIL[[:space:]]|Test Files[[:space:]]|No test files found|RUN[[:space:]]+v[0-9]|Unhandled (Error|Rejection)|Errors[[:space:]]+[0-9]+ error|[Ff]ailed to load config|Startup Error|Failed:[[:space:]]|pr-related-tests: failed in')

  [ ${#fails[@]} -gt 0 ] || { echo no-failing-test >&2; return 1; }
  local unique
  unique=$(printf '%s\n' "${fails[@]}" | sort -u)
  # Every started vitest run ended in a summary, and the summaries count
  # exactly the files the FAIL lines name: a run that died, or a failure
  # printed some other way, leaves these unequal.
  if [ "$started" -ne "$summaries" ] || [ "$failed_files" -ne "$(wc -l <<<"$unique" | tr -d ' ')" ]; then
    echo unparseable-log >&2
    return 1
  fi
  # Every package the runner reported failed has a FAIL line of its own.
  local pkg
  for pkg in "${orchestrated[@]+"${orchestrated[@]}"}"; do
    cut -f1 <<<"$unique" | grep -xF -- "$pkg" >/dev/null || { echo unparseable-log >&2; return 1; }
  done
  printf '%s\n' "$unique"
}

# Whether a failing (label, path) is on the list: the path itself from the
# repository root, or apps/<label>/<path> or packages/<label>/<path>.
listed() {
  local label=$1 path=$2 entries=$3
  grep -qxF -- "$path" <<<"$entries" && return 0
  [ -n "$label" ] || return 1
  grep -qxF -- "apps/$label/$path" <<<"$entries" ||
    grep -qxF -- "packages/$label/$path" <<<"$entries"
}

# The decision. Prints `<RERUN|SKIP> <reason>` and the pr number on a second
# line; `stage=pre` stops before the logs or annotations (the live path reads
# them only then) with `READY <job ids>` or `TIMEOUT <job id>`.
decide() {
  local dir=$1 stage=${2:-full}
  local run=$dir/run.json
  jq -e 'type == "object" and (.id | type == "number")' "$run" >/dev/null 2>&1 || { echo 'SKIP unreadable-run'; return; }
  [ "$(jq -r '.event // ""' "$run")" = pull_request ] || { echo 'SKIP not-a-pr-run'; return; }
  [ "$(jq -r '.path // ""' "$run")" = .github/workflows/test.yml ] || { echo 'SKIP not-test-workflow'; return; }
  local ended
  ended=$(jq -r '"\(.status // "")/\(.conclusion // "")"' "$run")
  [ "$ended" = completed/failure ] || [ "$ended" = completed/cancelled ] || { echo 'SKIP not-failed'; return; }
  local repo head_repo head
  repo=$(jq -r '.repository.full_name // ""' "$run")
  head_repo=$(jq -r '.head_repository.full_name // ""' "$run")
  head=$(jq -r '.head_sha // ""' "$run")
  [ -n "$repo" ] && [ "$repo" = "$head_repo" ] || { echo 'SKIP fork'; return; }
  [[ $head =~ ^[0-9a-f]{40}$ ]] || { echo 'SKIP unreadable-run'; return; }
  [ "$(jq -r '.run_attempt // 0' "$run")" = 1 ] || { echo 'SKIP already-rerun'; return; }

  jq -e '.workflow_runs | type == "array"' "$dir/head-runs.json" >/dev/null 2>&1 || { echo 'SKIP unreadable-head-runs'; return; }
  if jq -e --arg h "$head" --argjson wf "$(jq '.workflow_id // 0' "$run")" '
      [.workflow_runs[] | select(.head_sha == $h and .workflow_id == $wf and ((.run_attempt // 1) >= 2))]
      | length > 0' "$dir/head-runs.json" >/dev/null 2>&1; then
    echo 'SKIP head-already-rerun'; return
  fi

  local pr
  pr=$(jq -r 'if (.pull_requests | type == "array") and (.pull_requests | length) == 1
              then (.pull_requests[0].number | tostring) else "" end' "$run" 2>/dev/null) || pr=
  [[ $pr =~ ^[0-9]+$ ]] || { echo 'SKIP no-pr'; return; }
  jq -e --argjson n "$pr" '.number == $n' "$dir/pr.json" >/dev/null 2>&1 || { printf 'SKIP unreadable-pr\n%s\n' "$pr"; return; }
  [ "$(jq -r '.state // ""' "$dir/pr.json")" = open ] || { printf 'SKIP pr-closed\n%s\n' "$pr"; return; }
  [ "$(jq -r '.head.sha // ""' "$dir/pr.json")" = "$head" ] || { printf 'SKIP head-moved\n%s\n' "$pr"; return; }
  [ "$(jq -r '.head.repo.full_name // ""' "$dir/pr.json")" = "$repo" ] || { printf 'SKIP fork\n%s\n' "$pr"; return; }

  local jobs=$dir/jobs.json
  jq -e '(.jobs | type == "array") and (.jobs | length) > 0 and ((.total_count // 0) == (.jobs | length))' "$jobs" >/dev/null 2>&1 ||
    { printf 'SKIP unreadable-jobs\n%s\n' "$pr"; return; }

  local lost
  lost=$(jq -r --arg shard "$shard_job_re" --argjson slow "$CHECKOUT_SLOW_SECONDS" \
    "$CANCELLED_DEF"' cancelled_shard($shard; $slow)' "$jobs" 2>/dev/null) || lost=
  if [[ $lost =~ ^timeout\ [1-9][0-9]*$ ]]; then
    if [ "$stage" = pre ]; then
      printf 'TIMEOUT %s\n%s\n' "${lost#timeout }" "$pr"
    elif ! jq -e 'type == "array"' "$dir/annotations.json" >/dev/null 2>&1; then
      printf 'SKIP unreadable-annotations\n%s\n' "$pr"
    elif ! jq -e --arg note "$TIME_LIMIT_NOTE" 'any(.[]; .annotation_level == "failure"
        and ((.message // "") | startswith($note)))' "$dir/annotations.json" >/dev/null 2>&1; then
      printf 'SKIP not-timed-out\n%s\n' "$pr"
    else
      printf 'RERUN checkout-timeout\n%s\n' "$pr"
    fi
    return
  elif [ "$lost" != none ]; then
    lost=$(tr -cd 'a-z-' <<<"$lost")
    printf 'SKIP %s\n%s\n' "${lost:-unreadable-jobs}" "$pr"; return
  fi
  [ "$ended" = completed/failure ] || { printf 'SKIP run-cancelled\n%s\n' "$pr"; return; }

  local odd
  odd=$(jq -r '[.jobs[] | (.conclusion // "none") | select(. != "success" and . != "skipped" and . != "failure")] | first // ""' "$jobs")
  [ -z "$odd" ] || { printf 'SKIP job-%s\n%s\n' "$(tr -cd 'a-z_' <<<"$odd")" "$pr"; return; }

  local name steps shards=() job_ids=() job_names=() fanin='' fanin_seen=0 id
  while IFS=$'\t' read -r id name steps; do
    if [[ $name =~ $shard_job_re ]]; then
      local step ok=1
      [ -n "$steps" ] || ok=0
      while IFS= read -r step; do
        [ -z "$step" ] || [[ $step =~ $suite_step_re ]] || ok=0
      done < <(tr '\037' '\n' <<<"$steps")
      [ "$ok" = 1 ] || { printf 'SKIP other-step-failed\n%s\n' "$pr"; return; }
      [[ $id =~ ^[0-9]+$ ]] || { printf 'SKIP unreadable-jobs\n%s\n' "$pr"; return; }
      shards+=("$id")
    elif job_flake_step "$name" >/dev/null; then
      [ "$steps" = "$(job_flake_step "$name")" ] || { printf 'SKIP other-step-failed\n%s\n' "$pr"; return; }
      [[ $id =~ ^[0-9]+$ ]] || { printf 'SKIP unreadable-jobs\n%s\n' "$pr"; return; }
      job_ids+=("$id")
      job_names+=("$name")
    elif [ "$name" = test ]; then
      [ "$fanin_seen" = 0 ] || { printf 'SKIP unreadable-jobs\n%s\n' "$pr"; return; }
      fanin_seen=1
      fanin=$steps
    else
      printf 'SKIP other-job-failed\n%s\n' "$pr"; return
    fi
  done < <(jq -r '.jobs[] | select(.conclusion == "failure")
                  | [(.id | tostring), .name,
                     ([.steps[]? | select(.conclusion == "failure") | .name] | join("\u001f"))] | @tsv' "$jobs")
  [ ${#shards[@]} -gt 0 ] || [ ${#job_ids[@]} -gt 0 ] || { printf 'SKIP no-failed-shard\n%s\n' "$pr"; return; }
  # The fan-in stops at its first red step: "Require all shards green" when a
  # shard failed, else the roll-up step of a listed job that failed.
  if [ "$fanin_seen" = 1 ]; then
    local fanin_ok=0
    if [ ${#shards[@]} -gt 0 ]; then
      [ "$fanin" != 'Require all shards green' ] || fanin_ok=1
    else
      for name in "${job_names[@]}"; do
        [ "$fanin" != "$(job_flake_fanin_step "$name")" ] || fanin_ok=1
      done
    fi
    [ "$fanin_ok" = 1 ] || { printf 'SKIP other-step-failed\n%s\n' "$pr"; return; }
  fi

  if [ "$stage" = pre ]; then
    printf 'READY %s\n%s\n' "${shards[*]+"${shards[*]}"} ${job_ids[*]+"${job_ids[*]}"}" "$pr"
    return
  fi

  local entries files label path why
  entries=$(list_entries "$dir/known-flakes.txt" 2>/dev/null) || entries=
  for id in "${shards[@]+"${shards[@]}"}"; do
    if ! files=$(failing_files "$dir/logs/$id.log" 2>"$dir/why.txt"); then
      why=$(tr -cd 'a-z-' <"$dir/why.txt")
      printf 'SKIP %s\n%s\n' "${why:-unparseable-log}" "$pr"; return
    fi
    local row
    while IFS= read -r row; do
      # Split by hand: `read` with a tab IFS drops an empty first field.
      label=${row%%$'\t'*}
      path=${row#*$'\t'}
      if ! listed "$label" "$path" "$entries"; then
        printf 'SKIP unlisted-failure\n%s\n' "$pr"; return
      fi
      echo "flake-rerun: shard job $id: listed flake ${label:+$label }$path" >&2
    done <<<"$files"
  done

  [ ${#job_ids[@]} -gt 0 ] || { printf 'RERUN known-flake\n%s\n' "$pr"; return; }
  local i sigs
  for i in "${!job_ids[@]}"; do
    id=${job_ids[$i]}
    name=${job_names[$i]}
    sigs=$(job_list_entries "$dir/known-job-flakes.txt" "$name" 2>/dev/null) || sigs=
    if ! job_signature_listed "$dir/logs/$id.log" "$sigs" 2>"$dir/why.txt"; then
      why=$(tr -cd 'a-z-' <"$dir/why.txt")
      printf 'SKIP %s\n%s\n' "${why:-unlisted-job-failure}" "$pr"; return
    fi
    echo "flake-rerun: $name job $id: listed signature" >&2
  done
  printf 'RERUN known-job-flake\n%s\n' "$pr"
}

verdict_line() { # run, head, pr, verdict words
  printf 'flake-rerun run=%s head=%s pr=%s verdict=%s reason=%s\n' "$1" "$2" "${3:--}" "${4%% *}" "${4#* }"
}

cmd_verdict() { # dir, [pr the sweep found the run for, when the verdict names none]
  local dir=$1 out first pr run head
  out=$(decide "$dir")
  first=$(head -n1 <<<"$out")
  pr=$(sed -n 2p <<<"$out")
  [ -n "$pr" ] || pr=${2:-}
  run=$(jq -r '.id // "-"' "$dir/run.json" 2>/dev/null | tr -cd '0-9') || run=
  head=$(jq -r '.head_sha // "-"' "$dir/run.json" 2>/dev/null | tr -cd '0-9a-f') || head=
  verdict_line "${run:--}" "${head:--}" "$pr" "$first"
}

# One temporary folder for the whole command, removed on exit; each judged run
# gets its own folder inside it.
make_root() {
  [ -n "$work_root" ] && return 0
  work_root=$(mktemp -d) || { work_root=''; return 1; }
}

# The one judgement both paths use: the event's run (`run`) and each run the
# sweep picks. <expect pr>, from the sweep, is the pull request the run was
# found for; a run that names another is left alone.
judge_run() { # run id, dry (true|false), [expect pr]
  local id=$1 dry=$2 expect=${3:-}
  local flakes=${FLAKES:-ci/known-flakes.txt} job_flakes=${JOB_FLAKES:-ci/known-job-flakes.txt}
  [[ $id =~ ^[1-9][0-9]*$ ]] || { verdict_line - - - 'SKIP bad-run-id'; return 0; }
  [ -n "${REPO:-}" ] && [[ $REPO =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]] || { verdict_line "$id" - - 'SKIP no-repo'; return 0; }
  local dir
  if ! make_root || ! dir=$(mktemp -d "$work_root/run.XXXXXX"); then
    verdict_line "$id" - - 'SKIP no-temp'
    return 0
  fi
  mkdir -p "$dir/logs"
  cp "$flakes" "$dir/known-flakes.txt" 2>/dev/null || : >"$dir/known-flakes.txt"
  cp "$job_flakes" "$dir/known-job-flakes.txt" 2>/dev/null || : >"$dir/known-job-flakes.txt"

  "$GH" api "repos/$REPO/actions/runs/$id" >"$dir/run.json" 2>/dev/null || : >"$dir/run.json"
  local head wf pr
  head=$(jq -r '.head_sha // ""' "$dir/run.json" 2>/dev/null) || head=
  wf=$(jq -r '.workflow_id // ""' "$dir/run.json" 2>/dev/null) || wf=
  pr=$(jq -r '.pull_requests[0].number // ""' "$dir/run.json" 2>/dev/null) || pr=
  if [[ $head =~ ^[0-9a-f]{40}$ ]] && [[ $wf =~ ^[0-9]+$ ]]; then
    "$GH" api "repos/$REPO/actions/workflows/$wf/runs?head_sha=$head&per_page=100" >"$dir/head-runs.json" 2>/dev/null || : >"$dir/head-runs.json"
  fi
  if [ -n "$expect" ] && [ -n "$pr" ] && [ "$pr" != "$expect" ]; then
    verdict_line "$id" "$(tr -cd '0-9a-f' <<<"$head")" "$(tr -cd '0-9' <<<"$pr")" 'SKIP pr-mismatch'
    return 0
  fi
  if [[ $pr =~ ^[0-9]+$ ]]; then
    "$GH" api "repos/$REPO/pulls/$pr" >"$dir/pr.json" 2>/dev/null || : >"$dir/pr.json"
  fi
  "$GH" api "repos/$REPO/actions/runs/$id/jobs?per_page=100" >"$dir/jobs.json" 2>/dev/null || : >"$dir/jobs.json"

  # Cheap checks first; the logs (megabytes each) or the annotations only for a
  # run that passes them.
  local pre rerun="runs/$id/rerun-failed-jobs"
  pre=$(decide "$dir" pre | head -n1)
  if [[ $pre == READY* ]]; then
    local job
    for job in ${pre#READY }; do
      # gh refuses to write a body holding terminal escapes without the flag;
      # vitest's colours are exactly that. The text is only parsed, never shown.
      "$GH" api --allow-escape-sequences "repos/$REPO/actions/jobs/$job/logs" >"$dir/logs/$job.log" 2>/dev/null ||
        rm -f "$dir/logs/$job.log"
    done
  elif [[ $pre == TIMEOUT* ]]; then
    "$GH" api "repos/$REPO/check-runs/${pre#TIMEOUT }/annotations?per_page=100" >"$dir/annotations.json" 2>/dev/null ||
      : >"$dir/annotations.json"
    rerun="jobs/${pre#TIMEOUT }/rerun"
  fi

  local line
  line=$(cmd_verdict "$dir" "$expect")
  echo "$line"
  [[ $line == *" verdict=RERUN "* ]] || return 0
  head=$(tr -cd '0-9a-f' <<<"$head")
  if [ "$dry" = true ]; then
    echo "flake-rerun run=$id head=$head dry run: nothing re-run"
    return 0
  fi
  # Re-read the run and the pull request just before acting: another rerun (a
  # person, a second copy of this workflow), a push or a close may have
  # happened since the reads above.
  if [ "$("$GH" api "repos/$REPO/actions/runs/$id" --jq '"\(.run_attempt)/\(.status)/\(.head_sha)"' 2>/dev/null)" != "1/completed/$head" ]; then
    echo "flake-rerun run=$id head=$head verdict=SKIP reason=run-changed"
    return 0
  fi
  if [ "$("$GH" api "repos/$REPO/pulls/$pr" --jq '"\(.state)/\(.head.sha)"' 2>/dev/null)" != "open/$head" ]; then
    echo "flake-rerun run=$id head=$head verdict=SKIP reason=pr-changed"
    return 0
  fi
  if [ "$("$GH" api "repos/$REPO/actions/workflows/$wf/runs?head_sha=$head&per_page=100" \
    --jq '[.workflow_runs[] | select((.run_attempt // 1) >= 2)] | length' 2>/dev/null)" != 0 ]; then
    echo "flake-rerun run=$id head=$head verdict=SKIP reason=head-changed"
    return 0
  fi
  if "$GH" api -X POST "repos/$REPO/actions/$rerun" >/dev/null 2>&1; then
    echo "flake-rerun run=$id head=$head rerun requested"
  else
    echo "::warning title=flake-rerun::rerun failed run=$id head=$head"
  fi
  return 0
}

# The hold labels, verbatim from scripts/queue-reentry.sh (the fixtures check
# the two lines match): a held pull request is a person's to move.
HOLD_LABELS='["hold","do-not-merge","do not merge","wip","blocked"]'

# Which open pull requests the sweep looks at. Prints "eligible" or why not.
# shellcheck disable=SC2016  # the single-quoted $s here and below are jq variables
SWEEP_PR_DEF='
  def sweep_pr($repo; $hold):
    if (.number | type) != "number"                     then "unreadable-pr"
    elif (.state // "") != "open"                       then "pr-closed"
    elif (.base.ref // "") != "main"                    then "base-not-main"
    elif (.draft | type) != "boolean"                   then "unreadable-pr"
    elif .draft                                         then "draft"
    elif (.head.repo.full_name // "") != $repo          then "fork"
    elif (.labels | type) != "array"                    then "unreadable-pr"
    elif ([.labels[] | (.name // "") | ascii_downcase] as $l
          | any($hold[]; . as $h | $l | index($h)))     then "held"
    elif ((.head.sha // "") | test("^[0-9a-f]{40}$") | not) then "unreadable-pr"
    else "eligible" end;
'

# Which run of a head the sweep judges: the newest pull_request run of test.yml
# at that head, failed or cancelled, and settled. Prints "judge <run id>" or why not.
# shellcheck disable=SC2016  # jq variables
SWEEP_RUN_DEF='
  def stamp: (.updated_at // "") as $t | (try ($t | fromdateiso8601) catch null);
  def sweep_run($h; $now; $settle):
    if (.workflow_runs | type) != "array" then "unreadable-runs"
    else [.workflow_runs[] | select(.head_sha == $h and .event == "pull_request")] as $r
      | if ($r | length) == 0 then "no-run"
        else ($r | max_by(.id)) as $x
        | if ($x.id | type) != "number"               then "unreadable-runs"
          elif ($x.status // "") != "completed"       then "run-pending"
          elif ($x.conclusion | IN("failure", "cancelled") | not) then "not-failed"
          elif ($x | stamp) == null                   then "unreadable-runs"
          elif ($now - ($x | stamp)) < $settle        then "too-fresh"
          else "judge \($x.id)" end
        end
    end;
'

sweep_line() { # pr, head, verdict words
  printf 'flake-rerun sweep pr=%s head=%s verdict=%s reason=%s\n' "${1:--}" "${2:--}" "${3%% *}" "${3#* }"
}

cmd_sweep() {
  local dry=$1
  local max=${SWEEP_MAX:-5} judge_max=${SWEEP_JUDGE_MAX:-20} settle=${SWEEP_SETTLE_SECONDS:-600}
  local now=${NOW_EPOCH:-}
  [ -n "$now" ] || now=$(date +%s)
  [ -n "${REPO:-}" ] && [[ $REPO =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]] || { sweep_line - - 'SKIP no-repo'; return 0; }
  [[ $max =~ ^[0-9]+$ && $judge_max =~ ^[0-9]+$ && $settle =~ ^[0-9]+$ && $now =~ ^[0-9]+$ ]] ||
    { sweep_line - - 'SKIP bad-config'; return 0; }
  make_root || { sweep_line - - 'SKIP no-temp'; return 0; }

  # Up to 300 open pull requests into main, oldest first. Any page unreadable:
  # nothing at all.
  local list=$work_root/prs.jsonl page=1 n
  : >"$list"
  while [ "$page" -le 3 ]; do
    if ! "$GH" api "repos/$REPO/pulls?state=open&base=main&sort=created&direction=asc&per_page=100&page=$page" \
      >"$work_root/page.json" 2>/dev/null || ! jq -e 'type == "array"' "$work_root/page.json" >/dev/null 2>&1; then
      sweep_line - - 'SKIP unreadable-prs'
      return 0
    fi
    jq -c '.[]' "$work_root/page.json" >>"$list"
    n=$(jq 'length' "$work_root/page.json")
    [ "$n" -ge 100 ] || break
    page=$((page + 1))
  done

  local rows
  if ! rows=$(jq -s -r --arg repo "$REPO" --argjson hold "$HOLD_LABELS" "$SWEEP_PR_DEF"'
      sort_by(.number) | .[] | [(.number | tostring), (.head.sha // "-" | tostring), sweep_pr($repo; $hold)] | @tsv' \
    "$list" 2>/dev/null); then
    sweep_line - - 'SKIP unreadable-prs'
    return 0
  fi

  local pr head why pick out open=0 judged=0 reruns=0
  # The rows on fd 3, so nothing the loop runs can read them from stdin.
  while IFS=$'\t' read -r -u 3 pr head why; do
    [ -n "$pr" ] || continue
    open=$((open + 1))
    pr=$(tr -cd '0-9' <<<"$pr")
    head=$(tr -cd '0-9a-f' <<<"$head")
    if [ "$why" != eligible ]; then
      sweep_line "$pr" "$head" "SKIP $(tr -cd 'a-z-' <<<"$why")"
      continue
    fi
    if [ "$reruns" -ge "$max" ] || [ "$judged" -ge "$judge_max" ]; then
      sweep_line "$pr" "$head" 'SKIP cap'
      continue
    fi
    "$GH" api "repos/$REPO/actions/workflows/test.yml/runs?head_sha=$head&event=pull_request&per_page=100" \
      >"$work_root/runs.json" 2>/dev/null || : >"$work_root/runs.json"
    pick=$(jq -r --arg h "$head" --argjson now "$now" --argjson settle "$settle" \
      "$SWEEP_RUN_DEF"' sweep_run($h; $now; $settle)' "$work_root/runs.json" 2>/dev/null) || pick=
    if ! [[ $pick =~ ^judge\ [1-9][0-9]*$ ]]; then
      sweep_line "$pr" "$head" "SKIP $(tr -cd 'a-z-' <<<"${pick:-unreadable-runs}")"
      continue
    fi
    judged=$((judged + 1))
    out=$(judge_run "${pick#judge }" "$dry" "$pr")
    printf '%s\n' "$out"
    if grep -qE ' (rerun requested|dry run: nothing re-run)$' <<<"$out"; then
      reruns=$((reruns + 1))
    fi
  done 3<<<"$rows"
  echo "flake-rerun sweep open=$open judged=$judged rerun=$reruns dry=$dry"
  return 0
}

case ${1:-} in
  run)
    [ $# -ge 2 ] || { echo 'usage: flake-rerun.sh run <run id> [--dry-run]' >&2; exit 2; }
    dry=false
    [ "${3:-}" = --dry-run ] && dry=true
    make_root || true
    judge_run "$2" "$dry"
    ;;
  sweep)
    dry=false
    [ "${2:-}" = --dry-run ] && dry=true
    cmd_sweep "$dry"
    ;;
  verdict)
    [ $# -eq 2 ] || { echo 'usage: flake-rerun.sh verdict <dir>' >&2; exit 2; }
    cmd_verdict "$2"
    ;;
  files)
    [ $# -eq 2 ] || { echo 'usage: flake-rerun.sh files <log>' >&2; exit 2; }
    failing_files "$2"
    ;;
  check-list)
    [ $# -eq 2 ] || { echo 'usage: flake-rerun.sh check-list <file>' >&2; exit 2; }
    check_list "$2"
    ;;
  check-job-list)
    [ $# -eq 2 ] || { echo 'usage: flake-rerun.sh check-job-list <file>' >&2; exit 2; }
    check_job_list "$2"
    ;;
  *)
    echo 'usage: flake-rerun.sh run|sweep|verdict|files|check-list|check-job-list ...' >&2
    exit 2
    ;;
esac
