#!/usr/bin/env bash
# attest-pr-check.sh — did this check already pass on the queue entry's PR head?
#
# --help
# Purpose: in the merge queue, say whether a check already passed on the entry's
#          PR head, so its heavy job can be skipped. Never fails.
# Runs in: the merge-group `attest` steps of `lint`, `credential-free-build`,
#          `openapi-fresh`, `fixtures` and `codex-sandbox-macos`.
# To fix:  nothing to fix: `attested=false` runs the real check. The reason is on
#          stderr.
# Usage:   scripts/attest-pr-check.sh <context> <merge-group-head-ref> [<base-sha> <scope-mode> [<workflow-path>]]
# --help end
#
#   scripts/attest-pr-check.sh <context> <merge-group-head-ref> [<base-sha> <scope-mode> [<workflow-path>]]
#
# DOR-5130 step 1 (ci-steward's docs/plan-ci-efficiency.md, agreed with an
# adversarial reviewer, Nov 24). Four required checks (lint,
# credential-free-build, openapi-fresh, fixtures) caught no real failure in 457
# queue builds in the week of Nov 16-22, but cost a full job per queue entry
# and ejected 10 builds a week on flakes. In a merge group, each of those
# workflows first runs this. When the same check already succeeded on the
# entry's pull request at its current head, the heavy job is skipped (a skipped
# required job reports success) and the push-to-main run plus
# ci-after-merge-alert.yml are the backstop for a two-PR clash. Anything else runs
# the real check.
#
# Prints exactly one line for $GITHUB_OUTPUT: `attested=true` or
# `attested=false`, then a reason on stderr. It never fails: any doubt is
# `attested=false`, which runs the real check (fail toward running, never
# toward skipping).
#
# Attested only when all hold:
#   - the ref is a merge-queue ref naming one PR (queue-repeat-guard.sh);
#   - the PR is open, its head is a 40-hex SHA, and its base is main;
#   - the PR changes nothing that decides how its own pass is made or reused:
#     no workflow or local action (.github/workflows/, .github/actions/), and
#     not this script, scripts-test-scope.sh or queue-repeat-guard.sh, by
#     either name of a rename (SELF_JUDGING). Its file list must be complete;
#   - with <workflow-path>: the passing run's check suite is that workflow's
#     own pull_request run on the head, for this PR into main, so a
#     same-named job elsewhere, or another PR on the same commit into another
#     base, proves nothing (needs `actions: read`);
#
# WHAT THIS CANNOT DO. In a merge group the workflow file itself comes from the
# group commit, which includes the PR. This script is main's copy, but a PR
# that edits the workflow can stop calling it at all. The workflow refusal
# above covers an accidental case, not a deliberate edit; that needs the ruleset to
# run the workflow from main, and until then the push-to-main run and
# ci-after-merge-alert.yml are the backstop.
#   - the newest check run named <context> on that head was made by GitHub
#     Actions (app id 15368) and concluded `success`. On a PR's head commit
#     those come only from its pull_request runs: queue runs report on the
#     group commit, and no workflow here runs on a push to a PR branch.
#     `skipped`, `neutral`, a cancelled or still-running run does not attest.
#
#   - with <base-sha> and <scope-mode> (DOR-5535): main has changed no file in
#     the check's scope since that head was tested. The PR head's pass was
#     graded against the main it branched from, so a file in scope that main
#     changed since then is a clash the pass never saw: #4653's head passed
#     fixtures against a main without #4707, the queue reused that pass, and
#     main went red on 2026-11-29. The files are compare/<head>...<base-sha>
#     (main's side since the merge base, which is never newer than the main the
#     PR was tested on, so it can only over-count), judged by
#     `scripts-test-scope.sh <scope-mode>` beside this script. A compare that
#     fails or may be truncated, a scope that gives no verdict, or a file in
#     scope does not attest.
#
# Reads only, through `gh api` (GH overrides the binary). REPO defaults to
# $GITHUB_REPOSITORY, then dork-labs/dorkos. Needs scripts/queue-repeat-guard.sh
# beside it, and scripts/scripts-test-scope.sh when a scope is given. Fixtures: scripts/test-attest-pr-check.sh.

# --help (DOR-4950). A gate checked out alone, as the PR-side gates are, runs without it.
gate_help="$(dirname "$0")/lib/gate-help.sh"
# shellcheck source=lib/gate-help.sh
[ ! -r "$gate_help" ] || . "$gate_help"

set -uo pipefail

GH=${GH:-gh}
REPO=${REPO:-${GITHUB_REPOSITORY:-dork-labs/dorkos}}
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ACTIONS_APP_ID=15368

no() {
  echo "attested=false"
  echo "attest-pr-check: not attested, running the real check: $*" >&2
  exit 0
}

ctx=${1:-}
ref=${2:-}
base_sha=${3:-}
scope_mode=${4:-}
workflow=${5:-}
[[ "$ctx" =~ ^[a-z0-9][a-z0-9-]{0,60}$ ]] && [ -n "$ref" ] || no "usage: attest-pr-check.sh <context> <merge-group-head-ref> [<base-sha> <scope-mode> [<workflow-path>]]"
if [ -n "$base_sha$scope_mode" ]; then
  [[ "$base_sha" =~ ^[0-9a-f]{40}$ ]] || no "the queue base '$base_sha' is not a 40-hex SHA"
  [[ "$scope_mode" =~ ^[a-z]+$ ]] || no "the scope mode '$scope_mode' is not a word"
fi
if [ -n "$workflow" ]; then
  [ -n "$base_sha" ] || no "a workflow path needs the base and scope arguments before it"
  [[ "$workflow" =~ ^\.github/workflows/[A-Za-z0-9._-]+\.ya?ml$ ]] || no "the workflow path '$workflow' is not .github/workflows/<file>.yml"
fi

# A PR that changes how its own pass is produced or judged never has that pass
# reused: its workflows or the actions they run, or the scripts that decide a
# reuse (this one, the scope list its pull-request run reads, the ref guard).
SELF_JUDGING='^\.github/(workflows|actions)/|^scripts/(attest-pr-check|scripts-test-scope|queue-repeat-guard)\.sh$'

pr=$(bash "$here/queue-repeat-guard.sh" pr-from-ref "$ref" 2>/dev/null) || no "not a merge-queue ref: $ref"
[[ "$pr" =~ ^[1-9][0-9]*$ ]] || no "no PR number in $ref"

pull=$("$GH" api "repos/$REPO/pulls/$pr" --jq '{state, head: .head.sha, base: .base.ref, changed: .changed_files}' 2>/dev/null) || no "could not read #$pr"
state=$(jq -r '.state // ""' <<<"$pull" 2>/dev/null) || state=
head=$(jq -r '.head // ""' <<<"$pull" 2>/dev/null) || head=
base=$(jq -r '.base // ""' <<<"$pull" 2>/dev/null) || base=
changed=$(jq -r '.changed // ""' <<<"$pull" 2>/dev/null) || changed=
[ "$state" = open ] || no "#$pr is $state, not open"
[ "$base" = main ] || no "#$pr targets $base, not main"
[[ "$head" =~ ^[0-9a-f]{40}$ ]] || no "#$pr has no readable head"
[[ "$changed" =~ ^[0-9]+$ ]] || no "#$pr has no readable file count"

# The PR's own files, by both names of a rename. The list must be complete
# (GitHub stops at 3,000), or a self-judging file could be among the missing.
files=$("$GH" api --paginate "repos/$REPO/pulls/$pr/files?per_page=100" \
  --jq '.[] | [.filename, (.previous_filename // "")] | @tsv' 2>/dev/null) || no "could not read #$pr's files"
nown=$(grep -c . <<<"$files")
[ "$changed" -lt 3000 ] && [ "$nown" = "$changed" ] || no "#$pr's file list is incomplete ($nown of $changed)"
# No `grep -m 1` and no exit-status test: a reader that stops early can SIGPIPE
# the writer, and under pipefail that reads as "no match" (fail-open). Read it
# all, then test what it found.
hit=$(tr '\t' '\n' <<<"$files" | grep -E "$SELF_JUDGING")
[ -z "$hit" ] || no "#$pr changes ${hit%%$'\n'*}, which decides how its own pass is made or reused"

newest=$("$GH" api --paginate "repos/$REPO/commits/$head/check-runs?check_name=$ctx&per_page=100" \
  --jq '.check_runs[] | {app: .app.id, status, conclusion, started_at, suite: .check_suite.id, url: .details_url} | tojson' 2>/dev/null) ||
  no "could not read $ctx check runs on #$pr's head ${head:0:7}"
pick=$(jq -cs --argjson app "$ACTIONS_APP_ID" '
  [ .[] | select(.app == $app) ] | sort_by(.started_at // "") | last' <<<"$newest" 2>/dev/null) || pick=
verdict=$(jq -r '
  if . == null then "none"
  elif .status != "completed" then "unfinished"
  else (.conclusion // "none") end' <<<"${pick:-null}" 2>/dev/null) || verdict=unreadable

[ "$verdict" = success ] || no "$ctx on #$pr's head ${head:0:7} is $verdict"

# With a workflow path, the passing run must be that workflow's own
# pull_request run on this head, matched by check suite: a job of the same
# name in another workflow proves nothing.
if [ -n "$workflow" ]; then
  suite=$(jq -r '.suite // ""' <<<"$pick" 2>/dev/null) || suite=
  [[ "$suite" =~ ^[0-9]+$ ]] || no "the passing $ctx run names no check suite"
  # The run must also be for THIS pull request into main: another PR with the
  # same head commit into another base runs that base's copy of the workflow.
  runs=$("$GH" api --paginate "repos/$REPO/actions/runs?head_sha=$head&per_page=100" \
    --jq '.workflow_runs[] | {suite: .check_suite_id, path, event, prs: [(.pull_requests // [])[] | {n: .number, b: .base.ref}]} | tojson' 2>/dev/null) ||
    no "could not read the workflow runs on #$pr's head ${head:0:7}"
  from=$(jq -rs --argjson s "$suite" --argjson pr "$pr" '[ .[] | select(.suite == $s) ]
    | if length == 1 then
        "\(.[0].event) \(.[0].path) \(if (.[0].prs | any(.n == $pr and .b == "main")) then "this-pr" else "other-pr" end)"
      else "unknown" end' <<<"$runs" 2>/dev/null) || from=unknown
  [ "$from" = "pull_request $workflow this-pr" ] ||
    no "the passing $ctx run is not $workflow's pull_request run for #$pr into main (it is: $from)"
fi

if [ -n "$base_sha" ]; then
  # GitHub lists at most 3,000 files for a comparison; at that count the list
  # may be cut short, and a file in scope may be among the missing.
  since=$("$GH" api --paginate "repos/$REPO/compare/$head...$base_sha?per_page=100" \
    --jq '.files // [] | .[].filename' 2>/dev/null) ||
    no "could not compare #$pr's head ${head:0:7} with the queue base ${base_sha:0:7}"
  [ "$(grep -c . <<<"$since")" -lt 3000 ] || no "main changed 3,000 or more files since #$pr's head; the list may be cut short"
  in_scope=$(printf '%s\n' "$since" | bash "$here/scripts-test-scope.sh" "$scope_mode" 2>/dev/null) ||
    no "the $scope_mode scope gave no verdict"
  case "$in_scope" in
    false) ;;
    true) no "main changed a file in $ctx's scope since #$pr's head ${head:0:7} was tested" ;;
    *) no "the $scope_mode scope answered '$in_scope'" ;;
  esac
fi
echo "attested=true"
echo "attest-pr-check: $ctx already succeeded on #$pr at ${head:0:7}; the queue skips it (DOR-5130)." >&2
