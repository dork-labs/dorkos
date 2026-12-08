#!/usr/bin/env bash
# community-pg-green.sh — refuse to publish a Spaces image unless the space server's Postgres
# suite (test.yml's community-pg job) passed on the exact commit being published.
#
#   REPO=<owner/name> SHA=<commit> GH_TOKEN=<token with actions: read> scripts/ci/community-pg-green.sh
#
# The census of every space route against real Postgres runs in community-pg, which runs after
# merge (DOR-5130), not in the queue. A release is where it must have passed. Reads the test.yml
# runs at SHA and each run's jobs, and lets community-pg-green.jq decide. Exits 0 only on PASS.
set -euo pipefail
: "${REPO:?REPO is required}" "${SHA:?SHA is required}"
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
runs=$(gh api "repos/$REPO/actions/workflows/test.yml/runs?head_sha=$SHA&per_page=100" \
  --jq '[.workflow_runs[] | {id, event, status, conclusion, head_branch, head_sha, display_title}]')
facts=$(jq -n --arg sha "$SHA" '{sha: $sha, runs: []}')
for id in $(jq -r '.[] | select(.event == "push" or .event == "schedule") | .id' <<<"$runs"); do
  jobs=$(gh api --paginate "repos/$REPO/actions/runs/$id/jobs?per_page=100" \
    --jq '.jobs[] | {name, status, conclusion}' | jq -s '.')
  run=$(jq --argjson id "$id" '.[] | select(.id == $id)' <<<"$runs")
  facts=$(jq --argjson run "$run" --argjson jobs "$jobs" '.runs += [$run + {jobs: $jobs}]' <<<"$facts")
done
verdict=$(jq -r -f "$here/community-pg-green.jq" <<<"$facts")
echo "$verdict"
if [[ "$verdict" != PASS* ]]; then
  echo "::error title=community-pg::$verdict. The Spaces image is not published."
  exit 1
fi
