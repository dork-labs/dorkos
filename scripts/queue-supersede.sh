#!/usr/bin/env bash
# Cancels merge-queue builds that no longer matter (DOR-5579, step 1 of the
# thin-gates plan).
#
# Why this exists: every queue build runs on its own branch,
# gh-readonly-queue/main/pr-<n>-<parent sha>. When GitHub invalidates a build
# (an entry ahead failed or left, the PR was re-queued or re-pushed), it deletes
# or re-points that branch and starts new builds, but nothing stopped the old
# runs: test.yml, browser-test.yml and typecheck.yml key their concurrency on
# `github.ref` and cancel only on `pull_request`, and a queue ref is unique per
# build. Over Nov 24-30, 1 of 746 queue runs was ever cancelled, while about 17%
# of queue builds ran to completion for nothing, at about 232 runner-minutes
# each. Worse, when a re-queue reuses the same ref name (same PR, same parent),
# the new build waited in the old build's concurrency group until the dead one
# finished (#4774 on Nov 30: 16 minutes).
#
# Why not a concurrency key: `merge_group` has only `checks_requested` (no
# "destroyed" event), and a workflow-level concurrency expression sees only
# github, inputs and vars, with no function that can cut the PR number out of
# the ref. A per-PR key would need job-level groups on every heavy job and
# matrix leg, and would still miss a dequeue that starts no new build for that
# PR. A sweep that asks GitHub which builds are still live covers every case.
#
# THE RULE. A run is cancelled only when all of these hold:
#   - it is a merge_group run of one of HEAVY's workflows, not completed;
#   - its head_branch is a main queue ref;
#   - it is at least MIN_AGE seconds old (a fresh ref is never judged on a
#     possibly lagging listing);
#   - no ref refs/heads/<head_branch> points at its head_sha (the branch is
#     gone, or a newer build took the same name);
#   - its head_sha is not on main's recent history (a build that merged also
#     loses its branch; it is finished, not dead, and is left alone);
#   - and, read again on its own just before the cancel, the branch is still
#     gone or still points elsewhere.
# Every doubt keeps the run: an unreadable listing, an empty main history, a
# ref read that fails for any reason but "not found". A cancelled run can never
# count as green for anything live: its checks sit on a commit no live queue
# branch points at, and the queue reads only the live branch's commit.
#
# Order matters in `sweep`: the runs are listed BEFORE the refs. A run's branch
# exists before the run does, so a live run listed first is always found in a
# ref listing taken after it.
#
# Usage:
#   scripts/queue-supersede.sh stale <runs.json> <refs.json> <main-shas.txt>
#       runs.json: Actions run objects (id, event, path, status, head_branch,
#       head_sha, created_at); refs.json: a git/matching-refs answer;
#       main-shas.txt: commits on main, one per line. Prints one line per run
#       to cancel: "<run id> <reason> <workflow path> <head_branch>", reason
#       `branch-gone` or `branch-moved`. Exit 2 on unreadable input.
#       NOW (epoch seconds) overrides the clock, for tests.
#   scripts/queue-supersede.sh sweep [--dry-run]
#       REPO=<owner/name>. Reads GitHub through `gh`, re-checks each candidate's
#       ref, cancels it (or only says so with --dry-run). Prints
#       "CANCEL|WOULD-CANCEL|KEEP <run id> ..." lines. Exit 0 unless a read
#       that every decision needs failed (exit 1, nothing cancelled).
#
# Fixtures: scripts/test-queue-supersede.sh. Workflow:
# .github/workflows/queue-supersede.yml. Ledger:
# ci/ledger/*-queue-cancel-superseded.md.

set -uo pipefail

# The queue workflows worth cancelling: about 228 of a queue build's ~232
# runner-minutes (test ~156, browser-test ~61, typecheck ~11). The other
# merge_group workflows take a few minutes between them, and some have side
# effects (caches, previews) that should finish, so they are left alone.
HEAVY='[".github/workflows/test.yml",".github/workflows/browser-test.yml",".github/workflows/typecheck.yml"]'
MIN_AGE=${QUEUE_SUPERSEDE_MIN_AGE:-120}
QUEUE_REF_RE='^gh-readonly-queue/main/pr-[0-9]+-[0-9a-f]{40}$'

usage() {
  echo "usage: $0 stale <runs.json> <refs.json> <main-shas.txt> | sweep [--dry-run]" >&2
  exit 2
}

stale() {
  local runs=$1 refs=$2 shas=$3 now
  [[ -f "$runs" && -f "$refs" && -f "$shas" ]] || usage
  jq -e 'type == "array"' "$runs" >/dev/null 2>&1 || { echo "runs: not a JSON array" >&2; exit 2; }
  jq -e 'type == "array"' "$refs" >/dev/null 2>&1 || { echo "refs: not a JSON array" >&2; exit 2; }
  # No main history means "merged" cannot be told from "dead": judge nothing.
  grep -Eq '^[0-9a-f]{40}$' "$shas" || { echo "main history: no commits" >&2; exit 2; }
  now=${NOW:-$(date -u +%s)}
  jq -r -n \
    --slurpfile runs "$runs" --slurpfile refs "$refs" \
    --rawfile shas "$shas" --argjson heavy "$HEAVY" \
    --argjson now "$now" --argjson minage "$MIN_AGE" --arg re "$QUEUE_REF_RE" '
    ($refs[0] | map({key: (.ref // ""), value: (.object.sha // "")}) | from_entries) as $tips
    | ($shas | split("\n") | map(select(test("^[0-9a-f]{40}$"))) | map({key: ., value: true}) | from_entries) as $main
    | [$runs[0][]] | sort_by(.id) | .[]
    | select(.event == "merge_group")
    | select(.path as $p | any($heavy[]; . == $p))
    | select((.status // "completed") != "completed")
    | select((.head_branch // "") | test($re))
    | select((.head_sha // "") | test("^[0-9a-f]{40}$"))
    | select(((.created_at // "") | (try fromdateiso8601 catch $now)) <= ($now - $minage))
    | select($main[.head_sha] | not)
    | ($tips["refs/heads/" + .head_branch]) as $tip
    | select($tip != .head_sha)
    | "\(.id) \(if $tip == null then "branch-gone" else "branch-moved" end) \(.path) \(.head_branch)"
  ' || { echo "stale: jq failed" >&2; exit 2; }
}

# Prints the sha refs/heads/<branch> points at, "gone" on a 404, or fails.
ref_now() {
  local branch=$1 out err
  err=$(mktemp)
  if out=$(gh api "repos/$REPO/git/ref/heads/$branch" --jq '.object.sha' </dev/null 2>"$err"); then
    rm -f "$err"
    printf '%s\n' "$out"
    return 0
  fi
  if grep -q 'HTTP 404' "$err"; then
    rm -f "$err"
    echo gone
    return 0
  fi
  rm -f "$err"
  return 1
}

sweep() {
  local dry=0 wf id reason path branch sha tip
  [[ "${1:-}" == --dry-run ]] && dry=1
  [[ -n "${REPO:-}" ]] || { echo "sweep: REPO is not set" >&2; exit 2; }
  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT

  # 1. Runs first (see the header for why the order matters).
  echo '[]' >"$work/runs.json"
  for wf in $(jq -r '.[] | sub("^.github/workflows/"; "")' <<<"$HEAVY"); do
    gh api "repos/$REPO/actions/workflows/$wf/runs?event=merge_group&per_page=50" \
      --jq '.workflow_runs' >"$work/one.json" 2>/dev/null \
      || { echo "sweep: could not list $wf runs; nothing cancelled" >&2; return 1; }
    jq -s '.[0] + .[1]' "$work/runs.json" "$work/one.json" >"$work/all.json" \
      || { echo "sweep: unreadable $wf runs; nothing cancelled" >&2; return 1; }
    mv "$work/all.json" "$work/runs.json"
  done
  # 2. Then the live queue branches.
  gh api "repos/$REPO/git/matching-refs/heads/gh-readonly-queue/" >"$work/refs.json" 2>/dev/null \
    || { echo "sweep: could not list queue branches; nothing cancelled" >&2; return 1; }
  # 3. Then main's recent history (100 merges is well over a day of them).
  gh api "repos/$REPO/commits?sha=main&per_page=100" --jq '.[].sha' >"$work/main.txt" 2>/dev/null \
    || { echo "sweep: could not read main's history; nothing cancelled" >&2; return 1; }

  stale "$work/runs.json" "$work/refs.json" "$work/main.txt" >"$work/stale.txt" || return 1

  while read -r id reason path branch; do
    [[ -n "$id" ]] || continue
    sha=$(jq -r --argjson id "$id" '.[] | select(.id == $id) | .head_sha' "$work/runs.json")
    # 4. Read the branch again on its own: a listing could lag, this cannot
    #    make a live run look dead unless GitHub says "not found" for it too.
    if ! tip=$(ref_now "$branch"); then
      echo "KEEP $id could-not-recheck $path $branch"
      continue
    fi
    if [[ "$tip" == "$sha" ]]; then
      echo "KEEP $id live-on-recheck $path $branch"
      continue
    fi
    if ((dry)); then
      echo "WOULD-CANCEL $id $reason $path $branch"
      continue
    fi
    if gh api -X POST "repos/$REPO/actions/runs/$id/cancel" </dev/null >/dev/null 2>"$work/err"; then
      echo "CANCEL $id $reason $path $branch"
    else
      # 409: it finished between the listing and now. Anything else: left running.
      echo "KEEP $id cancel-refused($(tr '\n' ' ' <"$work/err" | cut -c1-120)) $path $branch"
    fi
  done <"$work/stale.txt"
  return 0
}

cmd=${1:-}
shift || :
case "$cmd" in
  stale) stale "$@" ;;
  sweep) sweep "$@" ;;
  *) usage ;;
esac
