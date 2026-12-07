#!/usr/bin/env bash
# Fixture suite for scripts/release-window-enqueue.sh, which queues armed,
# green pull requests GitHub left outside the merge queue while the release
# window was closed (.github/workflows/queue-reentry.yml, DOR-5661).
#
# Both ways it can be wrong are pinned. Queuing a pull request it should not
# merges a held, red, unarmed or stale head. Leaving one out is the stranded
# pull request this exists to end. The sweep half runs against a stubbed `gh`
# (GH=...) that answers from files and logs every call, so nothing reaches
# GitHub.
#
#   bash scripts/test-release-window-enqueue.sh

set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SCRIPT=$repo_root/scripts/release-window-enqueue.sh

if ! command -v jq >/dev/null 2>&1; then
  echo "release-window-enqueue fixtures: needs jq on PATH" >&2
  exit 2
fi

tmp=$(mktemp -d -t release-window-enqueue-test.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
pass=0
fail=0
out=""
rc=0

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

# The required checks, from the real file so a renamed check is caught here.
REQ=$(jq -c '[.contexts[]]' "$repo_root/ci/required-checks.json")
HEAD=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
RW=$(jq -nc -L "$repo_root/.github/scripts" 'include "required-workflow-runs"; required_workflows')

# An armed pull request outside the queue whose head is green on every
# required check and merges cleanly: each check from its own workflow (ids
# 100 + its index, or the repository copy's id for a ruleset workflow), one
# pull_request run each at 10:00.
base() {
  jq -n --argjson req "$REQ" --arg head "$HEAD" --argjson rw "$RW" '
    def wf($i; $name): ($rw[$name].repo // (100 + $i));
    def suite($i; $name): {createdAt: "2026-12-05T10:00:00Z",
                           workflowRun: {event: "pull_request", workflow: {databaseId: wf($i; $name)}}};
    {
    id: "PR_node", number: 7, state: "OPEN", isDraft: false, baseRefName: "main",
    mergeable: "MERGEABLE", headRefOid: $head,
    autoMergeRequest: {enabledAt: "2026-12-05T09:00:00Z"}, mergeQueueEntry: null,
    labels: {nodes: [{name: "review:deep"}]},
    commits: {nodes: [{commit: {oid: $head,
      checkSuites: {totalCount: ($req | length), nodes: [$req | to_entries[] | suite(.key; .value)]},
      statusCheckRollup: {contexts: {totalCount: ($req | length + 1), nodes: (
        [$req | to_entries[] | {__typename: "CheckRun", name: .value, status: "COMPLETED",
          conclusion: "SUCCESS", startedAt: "2026-12-05T10:01:00Z", checkSuite: suite(.key; .value)}]
        + [{__typename: "StatusContext", context: "security-review", state: "PENDING", createdAt: "2026-12-05T10:01:00Z"}])}}}}]}
  }'
}

verdict_of() { # jq filter applied to base(), then the verdict
  base | jq "$1" >"$tmp/pr.json"
  out=$(bash "$SCRIPT" verdict "$tmp/pr.json" 2>&1)
  rc=$?
}

ROLL='.commits.nodes[0].commit.statusCheckRollup.contexts'
SUITES='.commits.nodes[0].commit.checkSuites'

# --- verdict: the ones it queues ----------------------------------------------

verdict_of '.'
check 'armed, not queued, every required check green: queued' ENQUEUE "$out"
check '... exit 0' 0 "$rc"

verdict_of "($ROLL.nodes[] | select(.name == \"browser-test\") | .conclusion) = \"SKIPPED\"
            | ($ROLL.nodes[] | select(.name == \"db-check\") | .conclusion) = \"NEUTRAL\""
check 'skipped and neutral count as green, as GitHub counts them' ENQUEUE "$out"

verdict_of "$ROLL.nodes += [{__typename: \"CheckRun\", name: \"lint\", status: \"COMPLETED\", conclusion: \"FAILURE\",
              startedAt: \"2026-12-05T09:00:00Z\", checkSuite: {createdAt: \"2026-12-05T09:00:00Z\",
              workflowRun: {event: \"pull_request\", workflow: {databaseId: 999}}}}]"
check 'an older failed run of a check that later passed: queued' ENQUEUE "$out"

verdict_of "$SUITES.nodes += [{createdAt: \"2026-12-05T11:00:00Z\", workflowRun: {event: \"push\", workflow: {databaseId: 107}}}]"
check "a newer run of a check's workflow for another event: still green" ENQUEUE "$out"

verdict_of '.isCrossRepository = true'
check 'from a fork but armed by a maintainer: queued' ENQUEUE "$out"

# --- verdict: the ones it leaves alone -----------------------------------------

verdict_of '.autoMergeRequest = null'
check 'not armed: left alone' 'SKIP not-armed' "$out"

verdict_of '.mergeQueueEntry = {state: "QUEUED"}'
check 'already queued: left alone' 'SKIP queued' "$out"

verdict_of '.labels.nodes += [{name: "hold"}]'
check 'held: left alone' 'SKIP held' "$out"

verdict_of '.labels.nodes += [{name: "Do-Not-Merge"}]'
check 'do-not-merge, any case: left alone' 'SKIP held' "$out"

verdict_of "($ROLL.nodes[] | select(.name == \"lint\") | .conclusion) = \"FAILURE\""
check 'a required check failing: left alone' 'SKIP failing-checks' "$out"

verdict_of "($ROLL.nodes[] | select(.name == \"not-held\") | .conclusion) = \"CANCELLED\""
check 'a required check cancelled: not green' 'SKIP failing-checks' "$out"

verdict_of "($ROLL.nodes[] | select(.name == \"release-window\")) |= (.status = \"IN_PROGRESS\" | .conclusion = null)"
check 'release-window still running: a later sweep' 'SKIP checks-pending' "$out"

verdict_of "del($ROLL.nodes[] | select(.name == \"pr-gates\")) | $ROLL.totalCount -= 1"
check 'a required check that never reported: not green' 'SKIP checks-pending' "$out"

# #4054: the newest run of a workflow was cancelled before any job started.
# The older run's green no longer counts; GitHub reports the check expected.
verdict_of "$SUITES.nodes += [{createdAt: \"2026-12-05T11:00:00Z\", workflowRun: {event: \"pull_request\", workflow: {databaseId: 102}}}]"
check 'a newer run of a check'"'"'s workflow with no job of that name: not green (#4054)' 'SKIP checks-pending' "$out"

verdict_of '.isDraft = true'
check 'a draft: left alone' 'SKIP draft' "$out"

verdict_of '.baseRefName = "release"'
check 'not into main: left alone' 'SKIP base-not-main' "$out"

verdict_of '.state = "CLOSED"'
check 'closed: left alone' 'SKIP not-open' "$out"

verdict_of '.mergeable = "CONFLICTING"'
check 'conflicting with main: left alone' 'SKIP conflicting' "$out"

verdict_of '.mergeable = "UNKNOWN"'
check 'mergeability not computed yet: a later sweep' 'SKIP mergeability-unknown' "$out"

verdict_of '.commits.nodes[0].commit.oid = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"'
check 'the read head is not the pull request head: left alone' 'SKIP head-unknown' "$out"

verdict_of "$ROLL.totalCount = 500"
check 'more checks than were read: left alone' 'SKIP checks-unreadable' "$out"

verdict_of "$SUITES.totalCount = 500"
check 'more check suites than were read: left alone' 'SKIP checks-unreadable' "$out"

verdict_of 'del(.autoMergeRequest)'
check 'auto-merge not read: left alone' 'SKIP auto-merge-unknown' "$out"

echo 'not json' >"$tmp/bad.json"
out=$(bash "$SCRIPT" verdict "$tmp/bad.json" 2>&1)
rc=$?
check 'unreadable payload: a skip' 'SKIP unreadable-payload' "$out"
check '... exit 2' 2 "$rc"

base >"$tmp/pr.json"
out=$(REQUIRED_CHECKS=$tmp/none.json bash "$SCRIPT" verdict "$tmp/pr.json" 2>&1)
check 'required checks unreadable: left alone' 'SKIP required-checks-unknown' "$out"

# --- sweep against a stubbed gh -------------------------------------------------

fix=$tmp/fix
mkdir -p "$fix"
cat >"$tmp/gh" <<'EOF'
#!/usr/bin/env bash
# Answers release-window-enqueue.sh's reads from $FIX and logs every call.
args="$*"
number=
for a in "$@"; do case "$a" in number=*) number=${a#number=} ;; esac; done
case "$1 $2" in
  "api graphql")
    if [[ "$args" == *enqueuePullRequest* ]]; then
      for a in "$@"; do case "$a" in id=*) id=${a#id=} ;; head=*) head=${a#head=} ;; esac; done
      echo "ENQUEUE $id $head" >>"$GH_LOG"
      if [[ " ${FAKE_REFUSE:-} " == *" $id "* ]]; then
        echo "gh: Required status check \"release-window\" is expected." >&2
        exit 1
      fi
      echo '{"data":{"enqueuePullRequest":{"mergeQueueEntry":{"position":1}}}}'
    elif [[ -n "$number" ]]; then
      echo "QUEUED? $number" >>"$GH_LOG"
      if [[ " ${FAKE_NOW_QUEUED:-} " == *" $number "* ]]; then
        echo '{"data":{"repository":{"pullRequest":{"mergeQueueEntry":{"state":"QUEUED"}}}}}'
      else
        echo '{"data":{"repository":{"pullRequest":{"mergeQueueEntry":null}}}}'
      fi
    else
      echo "LIST" >>"$GH_LOG"
      [[ "${FAKE_FAIL:-}" == list ]] && { echo "HTTP 502" >&2; exit 1; }
      cat "$FIX/list.json"
    fi
    ;;
  *) echo "stub gh: unexpected $args" >&2; exit 1 ;;
esac
EOF
chmod +x "$tmp/gh"
export GH="$tmp/gh" GH_LOG="$tmp/gh.log" FIX="$fix" REPO=made-up/repo

# Open pull requests: #1 and #2 armed and green (the ones to queue); #3 held;
# #4 a red check; #5 not armed; #6 already queued; #7 armed and green, the
# second of two pages.
mk() { # number, extra jq filter
  base | jq --argjson n "$1" '.number = $n | .id = "PR_\($n)"' | jq "$2" >"$fix/pr-$1.json"
}
mk 1 '.'
mk 2 '.'
mk 3 '.labels.nodes += [{name: "hold"}]'
mk 4 "($ROLL.nodes[] | select(.name == \"test\") | .conclusion) = \"FAILURE\""
mk 5 '.autoMergeRequest = null'
mk 6 '.mergeQueueEntry = {state: "AWAITING_CHECKS"}'
mk 7 '.'
{
  jq -s '{data: {repository: {pullRequests: {pageInfo: {hasNextPage: true, endCursor: "c1"}, nodes: .}}}}' \
    "$fix"/pr-[1-6].json
  jq -s '{data: {repository: {pullRequests: {pageInfo: {hasNextPage: false}, nodes: .}}}}' "$fix/pr-7.json"
} >"$fix/list.json"

sweep() {
  : >"$GH_LOG"
  out=$(bash "$SCRIPT" sweep "$@" 2>&1)
  rc=$?
  log=$(cat "$GH_LOG")
}

sweep
check 'sweep: exit 0 when nothing is refused' 0 "$rc"
check 'sweep: reads every page' yes "$(has "$out" 'Open pull requests: 7')"
check 'sweep: queues exactly #1, #2 and #7, at their heads' \
  "ENQUEUE PR_1 $HEAD|ENQUEUE PR_2 $HEAD|ENQUEUE PR_7 $HEAD" \
  "$(grep '^ENQUEUE' <<<"$log" | paste -sd '|' -)"
check 'sweep: logs each one it queues' yes "$(has "$out" "PR #2 -> ENQUEUED at ${HEAD:0:10}, position 1")"
check 'sweep: says why an armed one was left out' yes "$(has "$out" 'PR #4 -> SKIP failing-checks')"
check 'sweep: says a held one was left out' yes "$(has "$out" 'PR #3 -> SKIP held')"
check 'sweep: counts' yes "$(has "$out" 'Queued: 3; refused: 0; left alone: 4')"

sweep --dry-run
check 'dry run: exit 0' 0 "$rc"
check 'dry run: nothing queued' no "$(has "$log" ENQUEUE)"
check 'dry run: says what it would queue' yes "$(has "$out" "PR #7 -> ENQUEUE at ${HEAD:0:10} (dry run")"

FAKE_REFUSE=PR_1 sweep
check 'a refusal: exit 1' 1 "$rc"
check "a refusal: GitHub's error and the PR number, as an error" yes \
  "$(has "$out" '::error::release-window-enqueue: PR #1 at aaaaaaaaaa: GitHub refused to queue it: gh: Required status check "release-window" is expected.')"
check 'a refusal: keeps going with the others' "ENQUEUE PR_1 $HEAD|ENQUEUE PR_2 $HEAD|ENQUEUE PR_7 $HEAD" \
  "$(grep '^ENQUEUE' <<<"$log" | paste -sd '|' -)"
check 'a refusal: counted' yes "$(has "$out" 'Queued: 2; refused: 1; left alone: 4')"

FAKE_REFUSE=PR_2 FAKE_NOW_QUEUED=2 sweep
check 'GitHub queued it by itself meanwhile: not a refusal' 0 "$rc"
check '... and says so' yes "$(has "$out" 'PR #2 -> already in the queue')"

FAKE_FAIL=list sweep
check 'the list cannot be read: exit 0, a warning' 0 "$rc"
check '... with the reason' yes "$(has "$out" '::warning::release-window-enqueue: could not list open pull requests: HTTP 502')"
check '... and nothing queued' no "$(has "$log" ENQUEUE)"

out=$(REPO='' bash "$SCRIPT" sweep 2>&1)
check 'no REPO: a warning, nothing swept' yes "$(has "$out" 'REPO is not set')"

# --- wiring ---
WF=$repo_root/.github/workflows/queue-reentry.yml
for f in scripts/release-window-enqueue.sh .github/scripts/required-check-state.jq .github/scripts/required-workflow-runs.jq ci/required-checks.json; do
  check "queue-reentry.yml checks out $f" yes "$(grep -qE "^ +${f//./\\.}\$" "$WF" && echo yes || echo no)"
done
check 'queue-reentry.yml runs the sweep' yes "$(grep -qF 'bash scripts/release-window-enqueue.sh sweep' "$WF" && echo yes || echo no)"
check 'queue-reentry.yml runs after the refresh and release-window' yes \
  "$(grep -qF 'workflows: [test, pr-gates, release-window, release-window-refresh]' "$WF" && echo yes || echo no)"

echo
echo "release-window-enqueue fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
