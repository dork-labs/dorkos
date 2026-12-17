#!/usr/bin/env bash
# security-verdict-pr.sh — which pull request did this review run judge?
#
#   .github/scripts/security-verdict-pr.sh <head-sha>
#
# The `security-verdict` job in .github/workflows/security-verdict.yml runs
# main's copy of this to find the one pull request whose verdict it posts. PRS
# (env) is the review run's `workflow_run.pull_requests` JSON. GitHub fills that
# list only for a pull request into the default branch, so a pull request into
# another branch (a daily release PR into release/*, or one stacked on another
# PR) arrives with none.
#
#   1. PRS: the first entry whose head is <head-sha>, as before.
#   2. Otherwise GitHub's pull requests for the commit
#      (repos/$REPO/commits/<head-sha>/pulls), keeping only OPEN ones whose
#      head is exactly <head-sha> in this repository. Exactly one is the
#      answer; none or several is no answer. (For a commit already on the
#      default branch GitHub lists only the PR that merged it, so a PR whose
#      head is such a commit gets no answer here.)
#
# Prints the number, or nothing when there is no single answer. The verdict
# rules are scripts/security-verdict-check.sh's, unchanged; this only says
# which pull request they are read on.
#
# Reads only, through `gh api` (GH overrides the binary). REPO defaults to
# $GITHUB_REPOSITORY, then dork-labs/dorkos.
#
# Exit codes: 0 answered (a number, or nothing); 2 usage, or GitHub could not
# be read. Fixtures: scripts/test-security-verdict-pr.sh.
set -euo pipefail

GH=${GH:-gh}
REPO=${REPO:-${GITHUB_REPOSITORY:-dork-labs/dorkos}}
head=${1:-}
[ $# -eq 1 ] && [[ "$head" =~ ^[0-9a-f]{40}$ ]] || {
  echo "usage: security-verdict-pr.sh <40-hex head sha>" >&2
  exit 2
}

pr=$(jq -r --arg h "$head" '[.[]? | select(.head.sha == $h) | .number] | first // empty' <<<"${PRS:-[]}" 2>/dev/null) || pr=
if [[ "$pr" =~ ^[1-9][0-9]*$ ]]; then
  echo "$pr"
  exit 0
fi

pulls=$("$GH" api --paginate "repos/$REPO/commits/$head/pulls?per_page=100" \
  --jq '.[] | {number, state, sha: .head.sha, repo: .head.repo.full_name} | tojson') || {
  echo "security-verdict-pr: could not read the pull requests for ${head:0:7}" >&2
  exit 2
}
matches=$(jq -rs --arg h "$head" --arg r "$REPO" '
  [ .[] | select(.state == "open" and .sha == $h and .repo == $r) | .number ] | unique | .[]' <<<"$pulls") || {
  echo "security-verdict-pr: could not parse the pull requests for ${head:0:7}" >&2
  exit 2
}
if [ "$(grep -c . <<<"$matches")" = 1 ] && [[ "$matches" =~ ^[1-9][0-9]*$ ]]; then
  echo "$matches"
fi
exit 0
