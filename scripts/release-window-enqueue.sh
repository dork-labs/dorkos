#!/usr/bin/env bash
# Puts armed, green pull requests into the merge queue that GitHub left
# outside it while the release window was closed (DOR-5661).
#
# Why this exists: GitHub moves a pull request with auto-merge on into the
# queue only when one of its required checks COMPLETES. While `release-window`
# holds (a freeze, or main's VERSION not on npm yet), an armed pull request can
# go green on everything else and wait. When the window lifts, nothing
# completes on its head, so nothing moves it. After 0.146.0, seven green pull
# requests (#5237, #5238, #5241, #5242, #5251, #5254, #5258) sat outside the
# queue from Dec 5 until the PM turned auto-merge off and on by hand.
#
# .github/workflows/queue-reentry.yml runs `sweep` from main's copy, after
# release-window-refresh.yml and after any `release-window` run that passed,
# so it follows the window lifting. For each open pull request:
#   - a draft, not into main                         -> nothing
#   - auto-merge off                                 -> nothing; not armed
#     (scripts/queue-reentry.sh handles one the queue took out)
#   - already in the queue                           -> nothing
#   - held (hold, do-not-merge, wip, blocked)        -> nothing
#   - not mergeable, or mergeability unknown         -> nothing
#   - a required check failing                       -> nothing
#   - a required check pending, missing, or green on an older run of a
#     workflow whose newest run on the head has no result (#4054)
#                                                    -> nothing; a later
#     sweep looks again
#   - otherwise                                      -> enqueue it at its head
# "Required" is ci/required-checks.json, judged by
# .github/scripts/required-check-state.jq, the rule queue-reentry.sh uses.
#
# It fails loudly. Each pull request it queues is logged. When GitHub refuses
# one, it prints GitHub's error with the pull request's number as a
# `::error::`, keeps going with the others, and exits 1 at the end. A refusal
# because the pull request has just entered the queue by itself is not one.
# A read that fails is a `::warning::` and means "do nothing".
#
# Usage:
#   scripts/release-window-enqueue.sh verdict <pr.json>
#       <pr.json> is one node of LIST_QUERY below. Prints ENQUEUE or
#       SKIP <reason>. Exit 2 when it is not JSON.
#   scripts/release-window-enqueue.sh sweep [--dry-run]
#       reads every open pull request, decides and queues (prints, never
#       writes, with --dry-run)
#
# Environment: GH (default gh), REPO (owner/name, required for sweep),
# REQUIRED_CHECKS (default ci/required-checks.json beside this script),
# REQUIRED_CHECK_STATE_LIB (the directory of required-check-state.jq, default
# .github/scripts beside this script).
#
# Fixtures: scripts/test-release-window-enqueue.sh.

# shellcheck disable=SC2016  # the single-quoted $s are jq and GraphQL variables
set -uo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
GH=${GH:-gh}
required_file=${REQUIRED_CHECKS:-$here/../ci/required-checks.json}
state_lib=${REQUIRED_CHECK_STATE_LIB:-$here/../.github/scripts}

usage() {
  echo "usage: $0 verdict <pr.json> | sweep [--dry-run]" >&2
  exit 2
}

LIST_QUERY='query($owner:String!,$name:String!,$endCursor:String){
  repository(owner:$owner,name:$name){
    pullRequests(states:OPEN, first:25, after:$endCursor){
      pageInfo{ hasNextPage endCursor }
      nodes{ id number state isDraft baseRefName mergeable headRefOid
        autoMergeRequest{ enabledAt } mergeQueueEntry{ state }
        labels(first:100){ nodes{ name } }
        commits(last:1){ nodes{ commit{ oid
          checkSuites(first:100){ totalCount nodes{ createdAt workflowRun{ event workflow{ databaseId } } } }
          statusCheckRollup{ contexts(first:100){ totalCount nodes{ __typename
            ... on CheckRun{ name status conclusion startedAt checkSuite{ createdAt workflowRun{ event workflow{ databaseId } } } }
            ... on StatusContext{ context state createdAt } } } } } } } } } } }'

QUEUED_QUERY='query($owner:String!,$name:String!,$number:Int!){
  repository(owner:$owner,name:$name){ pullRequest(number:$number){ mergeQueueEntry{ state } } } }'

ENQUEUE_MUTATION='mutation($id:ID!,$head:GitObjectID!){
  enqueuePullRequest(input:{pullRequestId:$id, expectedHeadOid:$head}){
    mergeQueueEntry{ position } } }'

HOLD_LABELS='["hold","do-not-merge","do not merge","wip","blocked"]'

# verdict <pr.json>: prints ENQUEUE | SKIP <reason>.
verdict() {
  local src=$1 required v
  if ! jq -e 'type == "object"' "$src" >/dev/null 2>&1; then
    echo "SKIP unreadable-payload"
    return 2
  fi
  required=$(jq -c '[.contexts[]? | strings]' "$required_file" 2>/dev/null) || required=
  if [[ -z "$required" || "$required" == "[]" ]]; then
    echo "SKIP required-checks-unknown"
    return 0
  fi
  v=$(jq -r -L "$state_lib" --argjson hold "$HOLD_LABELS" --argjson req "$required" \
    'include "required-check-state";
    def head: (.commits.nodes[0].commit? // null);
    def held:
      [.labels.nodes[] | (.name // "") | ascii_downcase] as $l
      | any($hold[]; . as $h | $l | index($h));
    def listed($c): ($c | type) == "object" and (($c.nodes | type) == "array")
                    and ($c.totalCount // 0) <= ($c.nodes | length);
    def state_of($pr; $name):
      [$pr | head.statusCheckRollup.contexts.nodes[]]
      | required_state($name; [$pr | head.checkSuites.nodes[]]);

    if (.state // "") != "OPEN"                             then "SKIP not-open"
    elif (.isDraft | type) != "boolean"                     then "SKIP draft-unknown"
    elif .isDraft                                           then "SKIP draft"
    elif (.baseRefName // "") != "main"                     then "SKIP base-not-main"
    elif (has("autoMergeRequest") | not)                    then "SKIP auto-merge-unknown"
    elif .autoMergeRequest == null                          then "SKIP not-armed"
    elif (has("mergeQueueEntry") | not)                     then "SKIP queue-entry-unknown"
    elif .mergeQueueEntry != null                           then "SKIP queued"
    elif (.labels.nodes | type) != "array"                  then "SKIP labels-unreadable"
    elif held                                               then "SKIP held"
    elif .mergeable == "CONFLICTING"                        then "SKIP conflicting"
    elif .mergeable != "MERGEABLE"                          then "SKIP mergeability-unknown"
    elif head == null or head.oid != .headRefOid
         or ((.headRefOid // "") | test("^[0-9a-f]{40}$") | not)
                                                            then "SKIP head-unknown"
    elif (listed(head.statusCheckRollup.contexts) and listed(head.checkSuites)) | not
                                                            then "SKIP checks-unreadable"
    elif (. as $pr | any($req[]; state_of($pr; .) == "fail"))
                                                            then "SKIP failing-checks"
    elif (. as $pr | any($req[]; state_of($pr; .) != "pass"))
                                                            then "SKIP checks-pending"
    else "ENQUEUE" end' "$src" 2>/dev/null) || v=
  echo "${v:-SKIP unreadable-payload}"
}

sweep() {
  local dry=0 owner name
  [[ "${1:-}" == --dry-run ]] && dry=1
  warn() { echo "::warning::release-window-enqueue: $*"; }
  [[ "${REPO:-}" == */* ]] || { warn "REPO is not set; nothing swept"; return 0; }
  owner=${REPO%/*} name=${REPO#*/}
  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT

  if ! "$GH" api graphql --paginate -F owner="$owner" -F name="$name" -f query="$LIST_QUERY" \
         >"$work/list.json" 2>"$work/err.txt"; then
    warn "could not list open pull requests: $(tr '\n' ' ' <"$work/err.txt" | cut -c1-300)"
    return 0
  fi
  if ! jq -s -e 'all(.[]; (.data.repository.pullRequests.nodes | type) == "array")' \
         "$work/list.json" >/dev/null 2>&1; then
    warn "the list of open pull requests was unreadable: $(tr '\n' ' ' <"$work/list.json" | cut -c1-300)"
    return 0
  fi
  local open
  jq -s '[.[].data.repository.pullRequests.nodes[]]' "$work/list.json" >"$work/nodes.json"
  open=$(jq 'length' "$work/nodes.json")
  echo "Open pull requests: $open"

  local i pr head id v queued=0 refused=0 skipped=0
  for ((i = 0; i < open; i++)); do
    jq ".[$i]" "$work/nodes.json" >"$work/pr.json"
    pr=$(jq -r '.number' "$work/pr.json")
    v=$(verdict "$work/pr.json")
    if [[ "$v" != ENQUEUE ]]; then
      skipped=$((skipped + 1))
      # An armed pull request left out is what this exists for: say why.
      [[ "$v" == "SKIP not-armed" || "$v" == "SKIP queued" || "$v" == "SKIP draft" ]] ||
        echo "PR #$pr -> $v"
      continue
    fi
    head=$(jq -r '.headRefOid' "$work/pr.json")
    id=$(jq -r '.id' "$work/pr.json")
    if [[ $dry == 1 ]]; then
      echo "PR #$pr -> ENQUEUE at ${head:0:10} (dry run: not queued)"
      continue
    fi
    if "$GH" api graphql -f id="$id" -f head="$head" -f query="$ENQUEUE_MUTATION" \
         >"$work/out.json" 2>"$work/err.txt"; then
      queued=$((queued + 1))
      echo "PR #$pr -> ENQUEUED at ${head:0:10}, position $(jq -r '.data.enqueuePullRequest.mergeQueueEntry.position // "?"' "$work/out.json" 2>/dev/null)"
      continue
    fi
    # GitHub may have queued it by itself since the list was read.
    if "$GH" api graphql -F owner="$owner" -F name="$name" -F number="$pr" -f query="$QUEUED_QUERY" \
         2>/dev/null | jq -e '.data.repository.pullRequest.mergeQueueEntry != null' >/dev/null 2>&1; then
      echo "PR #$pr -> already in the queue (GitHub queued it since the list was read)"
      continue
    fi
    refused=$((refused + 1))
    echo "::error::release-window-enqueue: PR #$pr at ${head:0:10}: GitHub refused to queue it: $(cat "$work/err.txt" "$work/out.json" 2>/dev/null | tr '\n' ' ' | cut -c1-500)"
  done

  echo "Queued: $queued; refused: $refused; left alone: $skipped"
  [[ $refused == 0 ]]
}

cmd=${1:-}
shift || :
case "$cmd" in
  verdict)
    [[ -n "${1:-}" ]] || usage
    verdict "$1"
    ;;
  sweep) sweep "${1:-}" ;;
  *) usage ;;
esac
