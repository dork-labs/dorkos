#!/usr/bin/env bash
# queue-ejection-wait.sh — wait until the merge queue takes a failed PR out.
#
#   scripts/queue-ejection-wait.sh <queue-branch> <head-sha>
#
# DOR-5098, for .github/workflows/queue-ejection.yml. When a check fails in a
# queue build, GitHub takes the pull request out of the queue, but not at once:
# only when the builds ahead of it have ended. On 2026-12-31 #6559's
# browser-test failed at 00:49Z and it was taken out at 00:56Z, once #6592
# ahead of it had merged. So this looks for the ejection itself, one read every
# INTERVAL seconds, instead of guessing how long it takes.
#
# <queue-branch> is the failed run's branch,
# gh-readonly-queue/main/pr-<number>-<base sha>; <head-sha> the commit it built.
# Prints one line:
#   ejected   the pull request is open and no longer in the queue: the caller
#             starts the re-queue sweep, which decides whether it goes back;
#   rebuilt   it is in the queue on another commit, so this failure no longer
#             counts, and a failure of the new build starts its own wait;
#   closed    it merged or was closed;
#   timeout   still queued on that commit after POLLS reads.
# A read that fails is tried again at the next one. Reads only.
#
# GH overrides the gh binary; REPO defaults to $GITHUB_REPOSITORY, then
# dork-labs/dorkos. EJECTION_INTERVAL and EJECTION_POLLS override the wait.
# Exit codes: 0 one of the lines above; 2 usage.
# Fixtures: scripts/test-queue-ejection-wait.sh.
# shellcheck disable=SC2016  # the single-quoted $s are GraphQL variables
set -uo pipefail

GH=${GH:-gh}
REPO=${REPO:-${GITHUB_REPOSITORY:-dork-labs/dorkos}}
# 90 reads, 30 seconds apart: 45 minutes. A check that fails early waits for
# the build ahead, and a queue build's longest job is stopped at 38 minutes.
INTERVAL=${EJECTION_INTERVAL:-30}
POLLS=${EJECTION_POLLS:-90}

usage() {
  sed -n '4p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
  exit 2
}
[ $# -eq 2 ] && [[ "$2" =~ ^[0-9a-f]{40}$ ]] &&
  [[ "$1" =~ ^gh-readonly-queue/main/pr-([1-9][0-9]{0,8})-[0-9a-f]{40}$ ]] || usage
pr=${BASH_REMATCH[1]}
sha=$2

QUERY='query($owner:String!,$name:String!,$number:Int!){
  repository(owner:$owner,name:$name){ pullRequest(number:$number){
    state mergeQueueEntry{ headCommit{ oid } } } } }'

for ((i = 1; i <= POLLS; i++)); do
  # "<state> <none | building | the queue build's commit>"; building: the entry
  # has no commit yet.
  read -r state entry < <("$GH" api graphql -f query="$QUERY" \
    -f owner="${REPO%%/*}" -f name="${REPO#*/}" -F number="$pr" \
    --jq '.data.repository.pullRequest | "\(.state) \(if .mergeQueueEntry == null then "none" else (.mergeQueueEntry.headCommit.oid // "building") end)"' 2>/dev/null)
  case "${state:-}" in
    OPEN)
      if [ "$entry" = none ]; then
        echo "ejected"
        exit 0
      elif [[ "$entry" =~ ^[0-9a-f]{40}$ ]] && [ "$entry" != "$sha" ]; then
        echo "rebuilt"
        exit 0
      fi
      ;;
    MERGED | CLOSED)
      echo "closed"
      exit 0
      ;;
  esac
  [ "$i" -eq "$POLLS" ] || sleep "$INTERVAL"
done
echo "timeout"
