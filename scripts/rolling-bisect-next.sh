#!/usr/bin/env bash
# rolling-bisect-next.sh — decide, act, wait for the bisect run, decide again.
#
#   scripts/rolling-bisect-next.sh <run-id>
#
# ci-rolling-bisect.yml's `next` step (DOR-5122). A bisect run dispatched with the
# workflow's own token wakes nothing when it finishes (GitHub starts no
# workflow run for an event that token caused, dispatch excepted), and the
# schedule that sweeps for one (#4906) had started 0 times by Dec 1. So the
# job that starts a bisect run also waits for it, then decides again, until
# the bisect ends or the wait runs out:
#
#   1. `rolling-bisect.sh facts <run-id>` and `decide`: the same decision every
#      wake-up takes (the failed push run, a manual run_id, the schedule).
#   2. Act on it as before: `dispatch <sha>` dispatches the workflow on main
#      with the bisect inputs; `rerun <id>` re-runs that run's failed jobs.
#   3. Find the run to wait for, by id: after a dispatch, the bisect run of
#      this origin titled for <sha> that is newer than any before the dispatch
#      (`rolling-bisect.sh probe`); after a re-run, that run at a newer
#      attempt; after `wait` or `decided`, the newest bisect run of this origin
#      still in flight, which another job started.
#   4. Read that run every INTERVAL seconds until it completes, then go to 1.
#
# It stops after a verdict (culprit, inconclusive, skip), when nothing of this
# origin is in flight, or when POLLS reads are spent (the cap): then it exits
# 0 and the bisect is left to the wake-ups, which read the same record.
#
# THE RECORD (rolling-bisect.sh). Each decision that acted writes its record
# name to the step output `record` and the decision to decision.txt, newest
# last, and the workflow uploads that one record after this step, whatever
# its exit. Only the newest is needed: a decision key is the newest finished
# bisect run of the origin, so an older key never comes back, and a run this
# job started is in flight until it finishes, which `decide` answers `wait`.
# Every wake-up takes the same concurrency group, so none decides while this
# waits, and a later one finds the record and does nothing.
#
# Outputs (GITHUB_OUTPUT, newest value last): decision, origin, workflow, url,
# record. GH overrides the binary; REPO defaults to $GITHUB_REPOSITORY.
# ROLLING_BISECT_INTERVAL and ROLLING_BISECT_POLLS override the poll.
# Exit codes: 0 stopped as above; 1 a read or a dispatch failed; 2 usage.
# Fixtures: scripts/test-rolling-bisect-wait.sh.
set -uo pipefail

GH=${GH:-gh}
REPO=${REPO:-${GITHUB_REPOSITORY:-dork-labs/dorkos}}
BISECT=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/rolling-bisect.sh
OUT=${GITHUB_OUTPUT:-/dev/null}
# One read a minute. 300 reads is five hours: a 16-merge bisect of
# browser-test (a probe of H, 4 midpoints and the control, 22-27 minutes each
# on Dec 1, queue included) with up to 5 re-runs. ci-rolling-bisect.yml's timeout is above it.
INTERVAL=${ROLLING_BISECT_INTERVAL:-60}
POLLS=${ROLLING_BISECT_POLLS:-300}
polls=0

usage() {
  sed -n '4p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
  exit 2
}
out() { printf '%s=%s\n' "$1" "$2" >>"$OUT"; }
# One poll: sleep, then count it. 1 when the cap is spent.
tick() {
  [ "$polls" -lt "$POLLS" ] || return 1
  polls=$((polls + 1))
  sleep "$INTERVAL"
}

# Waits until run <id> is completed at attempt <min> or later. 1 at the cap.
await() {
  local id=$1 min=$2 st att
  echo "Waiting for bisect run $id."
  while tick; do
    read -r st att < <("$GH" api "repos/$REPO/actions/runs/$id" --jq '"\(.status) \(.run_attempt)"' 2>/dev/null)
    if [ "${st:-}" = completed ] && [ "${att:-0}" -ge "$min" ]; then
      echo "Bisect run $id finished after $polls reads."
      return 0
    fi
  done
  return 1
}

# The bisect run a dispatch started, newer than <before>, into `target`. 1 at
# the cap. Not in a subshell, so its reads count against the cap.
started() {
  local file=$1 origin=$2 sha=$3 before=$4 id
  while tick; do
    id=$(bash "$BISECT" probe "$file" "$origin" "$sha" 2>/dev/null) || id=
    if [ -n "$id" ] && [ "$id" -gt "$before" ]; then
      target=$id
      return 0
    fi
  done
  return 1
}

[ $# -eq 1 ] && [[ "$1" =~ ^[1-9][0-9]*$ ]] || usage
run=$1
while :; do
  bash "$BISECT" facts "$run" >facts.json || exit 1
  jq -c 'del(.points)' facts.json
  # decide reads the record first: `decided <key>` acts on nothing.
  decision=$(bash "$BISECT" decide facts.json) || exit 1
  echo "Decision: $decision"
  origin=$(jq -r .origin facts.json)
  file=$(jq -r .workflowFile facts.json)
  record=$(jq -r .record facts.json)
  out decision "$decision"
  out origin "$origin"
  out workflow "$(jq -r .workflow facts.json)"
  out url "$(jq -r .url facts.json)"
  target=
  min=1
  case "$decision" in
    dispatch\ *)
      sha=${decision#dispatch }
      before=$(bash "$BISECT" probe "$file" "$origin" "$sha") || exit 1
      "$GH" workflow run "$file" --repo "$REPO" --ref main \
        -f bisect_sha="$sha" -f bisect_of="$origin" || exit 1
      target=dispatched
      ;;
    rerun\ *)
      target=${decision#rerun }
      # Unrecorded when it fails, so the next wake-up tries again.
      min=$("$GH" api "repos/$REPO/actions/runs/$target" --jq .run_attempt) || min=
      if ! [[ "$min" =~ ^[1-9][0-9]*$ ]] || ! "$GH" run rerun "$target" --failed --repo "$REPO"; then
        echo "::warning::could not re-run $target"
        exit 0
      fi
      min=$((min + 1))
      ;;
    wait | decided\ *)
      record=
      target=$(bash "$BISECT" probe "$file" "$origin") || exit 1
      ;;
  esac
  if [ -n "$record" ]; then
    [[ "$record" =~ ^rolling-bisect-decided-[1-9][0-9]*-[1-9][0-9]*$ ]] || exit 1
    printf '%s\n' "$decision" >decision.txt
    out record "$record"
  fi
  if [ -z "$target" ]; then
    echo "Nothing of run $origin in flight: stopped."
    exit 0
  fi
  if [ "$target" = dispatched ]; then
    if ! started "$file" "$origin" "$sha" "${before:-0}"; then
      echo "The bisect run of ${sha:0:7} was not listed within the cap: the next wake-up resumes it."
      exit 0
    fi
  fi
  if ! await "$target" "$min"; then
    echo "Bisect run $target still running at the cap ($POLLS reads): the next wake-up resumes it."
    exit 0
  fi
  run=$origin
done
