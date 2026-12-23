#!/usr/bin/env bash
# gate-start-alarm.sh: says when a workflow failed to start, sat in the queue,
# or a gate never ran on a pull request head (Dec 8, 2026; ledger 261208-120500).
#
# From Dec 2 to Dec 8 every `pull_request_target` run in this repository ended
# in `startup_failure` before any job ran (GitHub stopped starting that event on
# public repositories), and nothing noticed for six days: a run that never
# starts posts no failed check, so no red ever showed. This looks for that
# shape directly, and for its quieter twins.
#
# It prints one line per problem and exits 1, or prints nothing and exits 0;
# exit 3 means it printed only `healed:` lines, no problem (problems and heals
# together still exit 1, with both printed); exit 2 means it could not read
# GitHub, which must not read as "all clear".
# It never writes to GitHub. An hourly DorkOS schedule runs it and sends any
# lines to the PM and the engineering coordinator; Actions cannot reach a
# DorkOS chat, and a scheduled workflow here starts hours late
# (ledger 261206-030000). Each check's window is chosen so hourly ticks name a
# problem once, with no gap between ticks.
#
#   1. startup_failure: any run created in the last WINDOW_MIN + 5 minutes
#      (the 5 covers a late tick, so a run in that overlap can be named by two
#      ticks; within one tick each workflow and event is named once).
#   2. stuck: any run still queued that was created between 2 and 1 windows ago,
#      so each is named once.
#   3. never ran: an open same-repository PR into main, not conflicting, whose
#      head was pushed between WINDOW_MIN + GRACE_MIN and GRACE_MIN minutes ago,
#      with no started run of a workflow in GATES on that head. The push time is
#      the branch's activity entry for that head, or its commit date if GitHub
#      lists none. A conflicting PR gets no `pull_request` runs at all, which
#      queue-reentry already reports. A `startup_failure` is not a start.
#      A head that seems to miss a gate is read again, by sha and by branch,
#      before it is named (Dec 22, #5982: one read came back short), and a
#      cut-off run list exits 2, never "never ran". A gate still missing after
#      that counts if the commit has a GitHub Actions check-run of its name, and
#      a PR whose mergeability GitHub reports as unknown is read again before it
#      is judged (Dec 22, #5977: "unknown", then "dirty"; ledger 261222-170000).
#   healed (Dec 12, PM, after #5619): a head of that PR pushed in the previous
#      tick's window (WINDOW_MIN before that), so the head the last tick judged,
#      had a gate that never ran, and the PR's current head is a different sha
#      with at least one gate run started: the last tick's alert healed itself.
#      Printed as `healed: #N at <old> superseded by <new>, gates running`.
#      No state is kept: the activity entries say which head the last tick saw.
#
# Usage: bash scripts/ci/gate-start-alarm.sh [owner/repo]
# Env: WINDOW_MIN (default 60), GRACE_MIN (default 15), RECHECK_SEC (default 30,
#      the pause before a second read of a head that seems to miss a gate),
#      NOW (epoch seconds, for fixtures), GH (the gh binary, for fixtures),
#      MERGEABLE_WAIT (default 3, seconds between re-reads of a PR whose
#      mergeability GitHub has not worked out yet), CALL_TIMEOUT (default 20, seconds
#      any one GitHub call may take), PARALLEL (default 4, PRs judged at once).
#      SINCE (the last tick that read GitHub: failed ticks' windows are covered).
# Fixtures: scripts/test-gate-start-alarm.sh.
set -uo pipefail

REPO=${1:-dork-labs/dorkos}
GH=${GH:-gh}
WINDOW_MIN=${WINDOW_MIN:-60}
GRACE_MIN=${GRACE_MIN:-15}
RECHECK_SEC=${RECHECK_SEC:-30}
MERGEABLE_WAIT=${MERGEABLE_WAIT:-3}
CALL_TIMEOUT=${CALL_TIMEOUT:-20}
[[ "$CALL_TIMEOUT" =~ ^[1-9][0-9]{0,2}$ ]] || CALL_TIMEOUT=20
PARALLEL=${PARALLEL:-4}
[[ "$PARALLEL" =~ ^[1-9]$ ]] || PARALLEL=4
[[ "$MERGEABLE_WAIT" =~ ^[0-9]{1,2}$ ]] || MERGEABLE_WAIT=3
NOW=${NOW:-$(date -u +%s)}

# The workflows that run on every PR head into main, by name (an org ruleset's
# copy has its own id but the same name, so a name counts either copy).
# A `workflow_run` workflow is not here: its run carries main's head sha, not the
# PR's; its own startup failures show in check 1.
GATES='["pr-gates","not-held","release-window"]'

[[ "$REPO" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || { echo "gate-start-alarm: bad repository '$REPO'" >&2; exit 2; }
ago() { jq -nr --argjson now "$NOW" --argjson m "$1" '$now - $m * 60 | todate'; }
# SINCE is the UTC time of the last tick that read GitHub, from the wrapper's state.
# When the ticks after it failed (a timeout, a TLS error, a deadline), nothing judged
# their windows, so every window's start moves back to cover them, up to a day (Dec 23,
# DorkOS Code). Unset, malformed or recent, it changes nothing.
missed=0
if [[ "${SINCE:-}" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]]; then
  missed=$(jq -nr --argjson now "$NOW" --arg s "$SINCE" --argjson w "$WINDOW_MIN" \
    '(($now - ($s | fromdate)) / 60 | floor) - $w | if . < 0 then 0 elif . > 1380 then 1380 else . end') || missed=0
  [[ "$missed" =~ ^[0-9]{1,4}$ ]] || missed=0
fi
fail_since=$(ago $((WINDOW_MIN + 5 + missed)))
stuck_from=$(ago $((2 * WINDOW_MIN + missed)))
stuck_to=$(ago "$WINDOW_MIN")
push_from=$(ago $((WINDOW_MIN + GRACE_MIN + missed)))
push_to=$(ago "$GRACE_MIN")
prev_from=$(ago $((2 * WINDOW_MIN + GRACE_MIN + missed)))
cant() { echo "gate-start-alarm: could not $1" >&2; exit 2; }
# Every GitHub call gets its own deadline (Dec 23: three hourly runs outlived the 120 s their
# scheduled Bash call allows). A call killed by the alarm fails like any failed call: exit 2.
gh_() { perl -e '$t = shift; alarm $t; exec { $ARGV[0] } @ARGV or exit 127' "$CALL_TIMEOUT" "$GH" "$@"; }

problems=0 heals=0
say() { echo "$1"; problems=$((problems + 1)); }
healed() { echo "$1"; heals=$((heals + 1)); }
# A run's name is the `name:` line of whatever workflow file ran, a fork's
# included, and these lines reach agents' turns: keep only plain characters and
# at most 60 of them, and print a run link only if it is this repository's.
clean() { printf '%s' "$1" | tr -cd 'A-Za-z0-9._ -' | cut -c1-60; }
link() {
  if [[ "$1" =~ ^https://github\.com/${REPO//./\\.}/actions/runs/[0-9]+$ ]]; then printf '%s' "$1"; else printf 'link withheld'; fi
}
stamp() { if [[ "$1" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]{8}Z$ ]]; then printf '%s' "$1"; else printf 'unknown time'; fi; }

# 1. Runs that never started.
failed=$(gh_ api --paginate "repos/$REPO/actions/runs?created=>=$fail_since&status=startup_failure&per_page=100" \
  --jq '.workflow_runs[] | [.name, .event, .html_url] | @tsv') || cant "list runs since $fail_since"
while IFS=$'\t' read -r name event url; do
  [ -n "$name" ] && say "startup_failure: $(clean "$name") on $(clean "$event") did not start ($(link "$url"))"
done < <(awk -F'\t' 'NF && !seen[$1 FS $2]++' <<<"$failed")

# 2. Runs no runner picked up (three held main's test on Dec 7, ci-steward).
stuck=$(gh_ api --paginate "repos/$REPO/actions/runs?status=queued&per_page=100" \
  --jq ".workflow_runs[] | select(.created_at >= \"$stuck_from\" and .created_at < \"$stuck_to\") | [.name, .event, .created_at, .html_url] | @tsv") ||
  cant "list queued runs"
while IFS=$'\t' read -r name event created url; do
  [ -n "$name" ] && say "stuck: $(clean "$name") on $(clean "$event") queued since $(stamp "$created") ($(link "$url"))"
done <<<"$stuck"

# The names of the runs on one sha that started (not startup_failure), as a JSON
# array. By sha, every page: a list shorter than its own total_count is a cut-off
# read and fails. With a branch: that branch's newest pull_request runs on the sha.
started_on() {
  if [ -n "${2:-}" ]; then
    gh_ api "repos/$REPO/actions/runs?branch=$(jq -rn --arg r "$2" '$r | @uri')&event=pull_request&per_page=100" |
      jq -cs --arg sha "$1" '[.[].workflow_runs[] | select(.head_sha == $sha)]'
  else
    gh_ api --paginate "repos/$REPO/actions/runs?head_sha=$1&per_page=100" |
      jq -cs '[.[].workflow_runs[]] as $runs
        | if ($runs | length) < ([.[].total_count // 0] | max // 0) then error("cut-off list") else $runs end'
  fi | jq -c '[.[] | select(.conclusion != "startup_failure") | .name]'
}

# The gates in GATES that started on one sha of branch $2, as a JSON array. A read
# that misses a gate is asked again after RECHECK_SEC, by sha and by branch, and a
# gate any read saw counts, since a run that started cannot un-start: at 14:17Z on
# Dec 22 one read saw no run on #5982's head, whose three gates started at 13:34Z.
gates_on() {
  local ran again branch checks
  ran=$(started_on "$1") || return 1
  # "once": the heal check's read of an old head, which is expected to miss gates (the last
  # tick alerted on it), so one read is enough and nothing waits. A wrong answer there can
  # only add or drop a `healed:` line, which the digest counts and nobody is messaged about.
  if [ "${3:-}" = once ]; then
    jq -c --argjson gates "$GATES" '. as $ran | [$gates[] | select(. as $g | $ran | index($g))]' <<<"$ran"
    return 0
  fi
  if [ "$(jq -r --argjson gates "$GATES" '$gates - . | length' <<<"$ran")" -gt 0 ]; then
    sleep "$RECHECK_SEC"
    again=$(started_on "$1") || return 1
    branch=$(started_on "$1" "$2") || return 1
    ran=$(jq -cn --argjson a "$ran" --argjson b "$again" --argjson c "$branch" '$a + $b + $c') || return 1
  fi
  # Still missing a gate after the re-reads: the commit's check-runs from GitHub Actions count
  # too (a gate's check-run carries its job's name, which is the gate's), so a runs index that
  # stays short cannot name a gate that ran (ledger 261222-170000).
  if [ "$(jq -r --argjson gates "$GATES" '$gates - . | length' <<<"$ran")" -gt 0 ]; then
    checks=$(gh_ api --paginate "repos/$REPO/commits/$1/check-runs?per_page=100" --jq '.check_runs[]' |
      jq -cs '[.[] | select(.app.slug == "github-actions" and .conclusion != "startup_failure") | .name]') ||
      return 1
    ran=$(jq -cn --argjson a "$ran" --argjson b "$checks" '$a + $b') || return 1
  fi
  jq -c --argjson gates "$GATES" '. as $ran | [$gates[] | select(. as $g | $ran | index($g))]' <<<"$ran"
}

# 3. Gates that never ran on a PR head pushed in the window, and heals.
# A PR not updated since the start of the last tick's window has no push in either
# window, so it is not read at all: each PR costs several GitHub calls (Dec 23).
prs=$(gh_ api "repos/$REPO/pulls?state=open&base=main&sort=updated&direction=desc&per_page=100" \
  --jq ".[] | select(.head.repo.full_name == \"$REPO\" and (.updated_at // \"$prev_from\") >= \"$prev_from\") | .number") ||
  cant "list pull requests"
# One PR: prints its `never ran:` and `healed:` lines; exits 2 (cant) if GitHub cannot be read.
judge_pr() {
  local number=$1 pr sha ref state unsure ref_q activity pushed previous started old old_missing missing
  [[ "$number" =~ ^[1-9][0-9]*$ ]] || return 0
  pr=$(gh_ api "repos/$REPO/pulls/$number" --jq '[.head.sha, .head.ref, .mergeable_state] | @tsv') ||
    cant "read PR #$number"
  IFS=$'\t' read -r sha ref state <<<"$pr"
  [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || return 0
  # GitHub works out mergeability on demand: the first read can say "unknown" for a PR that
  # conflicts, and a conflicting PR gets no runs at all (Dec 22: #5977 at d0d2850 was named
  # "never ran" by one run and was "dirty" a minute later). Ask again, twice, before judging.
  for _ in 1 2; do
    [[ -z "$state" || "$state" = unknown ]] || break
    sleep "$MERGEABLE_WAIT"
    pr=$(gh_ api "repos/$REPO/pulls/$number" --jq '[.head.sha, .head.ref, .mergeable_state] | @tsv') ||
      cant "read PR #$number"
    IFS=$'\t' read -r sha ref state <<<"$pr"
  done
  [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || return 0
  [ "$state" = "dirty" ] && return 0
  unsure=''
  [[ -z "$state" || "$state" = unknown ]] && unsure=' (GitHub has not said whether it conflicts with main)'
  ref_q=$(jq -rn --arg r "refs/heads/$ref" '$r | @uri')
  activity=$(gh_ api "repos/$REPO/activity?ref=$ref_q&per_page=10" \
    --jq '[.[] | {after, timestamp}]') || cant "read pushes to #$number"
  pushed=$(jq -r --arg sha "$sha" '[.[] | select(.after == $sha)][0].timestamp // empty' <<<"$activity") ||
    cant "read pushes to #$number"
  if [ -z "$pushed" ]; then
    pushed=$(gh_ api "repos/$REPO/commits/$sha" --jq '.commit.committer.date') || cant "read $sha"
  fi
  # The last tick's head: pushed in the window before this tick's, and not the head now.
  previous=$(jq -r --arg sha "$sha" --arg from "$prev_from" --arg to "$push_from" '
    [.[] | select(.after != $sha and (.after | type) == "string" and (.after | test("^[0-9a-f]{40}$"))
      and (.timestamp | type) == "string" and .timestamp >= $from and .timestamp < $to) | .after]
    | unique[]' <<<"$activity") || cant "read pushes to #$number"
  if [ -n "$previous" ]; then
    started=$(gates_on "$sha" "$ref" | jq -r 'length') || cant "list runs on $sha"
    for old in $previous; do
      [ "$started" -gt 0 ] || break
      old_missing=$(gates_on "$old" "$ref" once | jq -r --argjson gates "$GATES" '$gates - . | join(", ")') ||
        cant "list runs on $old"
      [ -n "$old_missing" ] && echo "healed: #$number at ${old:0:7} superseded by ${sha:0:7}, gates running"
    done
  fi
  [[ ! "$pushed" < "$push_from" && "$pushed" < "$push_to" ]] || return 0
  missing=$(gates_on "$sha" "$ref" | jq -r --argjson gates "$GATES" '$gates - . | join(", ")') || cant "list runs on $sha"
  [ -n "$missing" ] && echo "never ran: #$number at ${sha:0:7} has no run of $missing$unsure"
  return 0
}

# PRs are judged PARALLEL at a time (Dec 23: one PR after another took 70 s, over the run's
# 120 s budget under load). Each writes its own files, and they are read back in the order
# GitHub listed the PRs, so the output is the same as one at a time.
work=$(mktemp -d "${TMPDIR:-/tmp}/gate-start-alarm-prs.XXXXXX") || cant "make a temp folder"
trap 'rm -rf "$work"' EXIT
i=0
for number in $prs; do
  i=$((i + 1))
  while [ "$(jobs -rp | wc -l)" -ge "$PARALLEL" ]; do sleep 0.2; done
  ( judge_pr "$number" ) >"$work/$i.out" 2>"$work/$i.err" &
  echo "$!" >"$work/$i.pid"
done
for ((j = 1; j <= i; j++)); do
  wait "$(cat "$work/$j.pid")"
  echo $? >"$work/$j.rc"
done
for ((j = 1; j <= i; j++)); do
  if [ "$(cat "$work/$j.rc")" != 0 ]; then
    cat "$work/$j.err" >&2
    exit 2
  fi
  cat "$work/$j.err" >&2
  while IFS= read -r line; do
    case "$line" in
      'never ran:'*) say "$line" ;;
      'healed:'*) healed "$line" ;;
    esac
  done <"$work/$j.out"
done

if [ "$problems" -gt 0 ]; then exit 1; fi
if [ "$heals" -gt 0 ]; then exit 3; fi
exit 0
