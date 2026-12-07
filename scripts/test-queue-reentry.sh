#!/usr/bin/env bash
# Fixture suite for scripts/queue-reentry.sh, which puts a pull request back
# into the merge queue after the queue took it out
# (.github/workflows/queue-reentry.yml).
#
# Both ways it can be wrong are pinned. Turning auto-merge on when it should
# not undoes a person's dequeue or hold, or re-queues a head the queue keeps
# rejecting. Leaving it off when it should not is the idle pull request this
# exists to end. The sweep half runs against a stubbed `gh` (GH=...) that
# answers from files and logs every call, so nothing reaches GitHub.
#
#   bash scripts/test-queue-reentry.sh

set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SCRIPT=$repo_root/scripts/queue-reentry.sh

if ! command -v jq >/dev/null 2>&1; then
  echo "queue-reentry fixtures: needs jq on PATH" >&2
  exit 2
fi

tmp=$(mktemp -d -t queue-reentry-test.XXXXXX)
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
# pr-gates, not-held and release-window by workflow id: the repository's own
# copy (.repo) and organization ruleset 28474099's (.ruleset).
RW=$(jq -nc -L "$repo_root/.github/scripts" 'include "required-workflow-runs"; required_workflows')

# A pull request the queue took out at 12:00 for a failed check, whose head
# (pushed 10:00) is green on every required check and merges cleanly.
base() {
  jq -n --argjson req "$REQ" --arg head "$HEAD" --argjson rw "$RW" '{
    id: "PR_node", number: 7, state: "OPEN", isDraft: false, isCrossRepository: false, baseRefName: "main",
    mergeable: "MERGEABLE", headRefOid: $head,
    autoMergeRequest: null, mergeQueueEntry: null,
    labels: {nodes: [{name: "review:deep"}]},
    labelEvents: {nodes: []},
    events: {nodes: [
      {__typename: "AutoMergeEnabledEvent", createdAt: "2026-11-24T09:00:00Z", actor: {login: "doriancollier"}},
      {__typename: "AddedToMergeQueueEvent", createdAt: "2026-11-24T11:00:00Z", actor: {login: "doriancollier"}},
      {__typename: "RemovedFromMergeQueueEvent", createdAt: "2026-11-24T12:00:00Z", reason: "failed_checks", actor: {login: "github-merge-queue"}}]},
    removals: {nodes: [
      {createdAt: "2026-11-24T12:00:00Z", reason: "failed_checks",
       beforeCommit: {checkSuites: {nodes: [{checkRuns: {nodes: [{name: "browser-test"}]}}]}}}]},
    commits: {nodes: [{commit: {oid: $head,
      checkSuites: {nodes: [{createdAt: "2026-11-24T10:00:00Z"}, {createdAt: "2026-11-24T10:05:00Z"}]},
      statusCheckRollup: {contexts: {totalCount: ($req | length + 1), nodes: (
        [$req[] | {__typename: "CheckRun", name: ., status: "COMPLETED", conclusion: "SUCCESS", startedAt: "2026-11-24T10:01:00Z"}
          + (if $rw[.] then {checkSuite: {workflowRun: {workflow: {databaseId: $rw[.].repo}}}} else {} end)]
        + [{__typename: "StatusContext", context: "security-review", state: "PENDING", createdAt: "2026-11-24T10:01:00Z"}])}}}}]}
  }'
}

verdict_of() { # jq filter applied to base(), then the verdict
  base | jq --argjson rw "$RW" 'def wf($id): {checkSuite: {workflowRun: {workflow: {databaseId: $id}}}};'"$1" >"$tmp/pr.json"
  out=$(bash "$SCRIPT" verdict "$tmp/pr.json" 2>&1)
  rc=$?
}

# Events helpers for the filters below.
BOT='{login: "github-merge-queue"}'
APP='{login: "dorkos-merge-tail"}'
ME='{login: "doriancollier"}'

# --- verdict ------------------------------------------------------------------

verdict_of '.'
check 'ejected by the queue, green and mergeable: auto-merge back on' ENABLE "$out"
check '... exit 0' 0 "$rc"

verdict_of ".events.nodes[2].actor = {login: \"github-merge-queue[bot]\"}"
check 'the REST spelling of the queue bot counts too' ENABLE "$out"

verdict_of ".events.nodes[2].actor = $ME"
check 'a person took it out of the queue: left alone' 'SKIP removed-by-hand' "$out"

verdict_of ".events.nodes[2].actor = $APP"
check 'queue-repeat-guard took it out (as the app): left alone' 'SKIP removed-by-hand' "$out"

verdict_of '.labels.nodes += [{name: "hold"}]'
check 'held: left alone' 'SKIP held' "$out"

verdict_of '.labels.nodes += [{name: "Do-Not-Merge"}]'
check 'do-not-merge, any case: left alone' 'SKIP held' "$out"

verdict_of '.labels.nodes += [{name: "hold"}] | .mergeable = "CONFLICTING"'
check 'held and conflicting: no comment either' 'SKIP held' "$out"

verdict_of '.mergeable = "CONFLICTING"'
check 'conflicting with main: ask the author' COMMENT "$out"

verdict_of '.mergeable = "UNKNOWN"'
check 'mergeability not computed yet: wait' 'SKIP mergeability-unknown' "$out"

verdict_of '(.commits.nodes[0].commit.statusCheckRollup.contexts.nodes[] | select(.name == "lint") | .conclusion) = "FAILURE"'
check 'a required check failing: left alone' 'SKIP failing-checks' "$out"

verdict_of '(.commits.nodes[0].commit.statusCheckRollup.contexts.nodes[] | select(.name == "test")) |= (.status = "IN_PROGRESS" | .conclusion = null)'
check 'a required check still running: a later sweep' 'SKIP checks-pending' "$out"

verdict_of 'del(.commits.nodes[0].commit.statusCheckRollup.contexts.nodes[] | select(.name == "pr-gates"))
            | .commits.nodes[0].commit.statusCheckRollup.contexts.totalCount -= 1'
check 'a required check that never reported: not green' 'SKIP checks-pending' "$out"

verdict_of '(.commits.nodes[0].commit.statusCheckRollup.contexts.nodes[] | select(.name == "browser-test") | .conclusion) = "SKIPPED"
            | (.commits.nodes[0].commit.statusCheckRollup.contexts.nodes[] | select(.name == "db-check") | .conclusion) = "NEUTRAL"'
check 'skipped and neutral count as green, as GitHub counts them' ENABLE "$out"

verdict_of '.commits.nodes[0].commit.statusCheckRollup.contexts.nodes += [
              {__typename: "CheckRun", name: "not-held", status: "COMPLETED", conclusion: "FAILURE", startedAt: "2026-11-24T09:00:00Z"} + wf($rw["not-held"].repo)]'
check 'an older failed run of a check that later passed: green' ENABLE "$out"

verdict_of '.commits.nodes[0].commit.statusCheckRollup.contexts.nodes += [
              {__typename: "CheckRun", name: "not-held", status: "COMPLETED", conclusion: "FAILURE", startedAt: "2026-11-24T11:00:00Z"} + wf($rw["not-held"].repo)]'
check 'a newer failed run of a check that passed before: failing' 'SKIP failing-checks' "$out"

verdict_of '.commits.nodes[0].commit.checkSuites.nodes += [{createdAt: "2026-11-24T11:00:00Z", workflowRun: {event: "pull_request", workflow: {databaseId: 99}}}]
            | (.commits.nodes[0].commit.statusCheckRollup.contexts.nodes[] | select(.name == "lint")) += {checkSuite: {createdAt: "2026-11-24T10:00:00Z", workflowRun: {event: "pull_request", workflow: {databaseId: 99}}}}'
check "a newer run of lint's workflow with no lint job: not green (#4054)" 'SKIP checks-pending' "$out"

# pr-gates counts by workflow id: the ruleset's copy when it ran, else the
# repository's own, never another workflow's run of that name or a status.
PG='(.commits.nodes[0].commit.statusCheckRollup.contexts.nodes[] | select(.name == "pr-gates"))'
verdict_of "$PG |= . + wf(\$rw[\"pr-gates\"].ruleset)"
check "pr-gates: the ruleset's copy counts" ENABLE "$out"
verdict_of "$PG |= . + wf(999)"
check 'pr-gates: a run of that name from another workflow does not count' 'SKIP checks-pending' "$out"
verdict_of "$PG |= . + wf(999) | .commits.nodes[0].commit.statusCheckRollup.contexts.nodes += [{__typename: \"StatusContext\", context: \"pr-gates\", state: \"SUCCESS\", createdAt: \"2026-11-24T10:02:00Z\"}]"
check 'pr-gates: a commit status of that name does not count' 'SKIP checks-pending' "$out"
verdict_of ".commits.nodes[0].commit.statusCheckRollup.contexts.nodes += [$PG | .conclusion = \"FAILURE\" | .startedAt = \"2026-11-24T11:00:00Z\" | . + wf(999)]"
check "pr-gates: another workflow's newer red run is not this check" ENABLE "$out"
verdict_of ".commits.nodes[0].commit.statusCheckRollup.contexts.nodes += [$PG | .conclusion = \"FAILURE\" | .startedAt = \"2026-11-24T09:00:00Z\" | . + wf(\$rw[\"pr-gates\"].ruleset)]"
check "pr-gates: with both copies, the ruleset's decides, even when older (red)" 'SKIP failing-checks' "$out"
verdict_of "$PG |= (.conclusion = \"FAILURE\") | .commits.nodes[0].commit.statusCheckRollup.contexts.nodes += [$PG | .conclusion = \"SUCCESS\" | . + wf(\$rw[\"pr-gates\"].ruleset)]"
check "pr-gates: with both copies, the ruleset's decides (green)" ENABLE "$out"
REQUIRED_WORKFLOW_RUNS_LIB=$tmp/none verdict_of '.'
check 'no required-workflow ids to read: left alone' 'SKIP required-workflows-unknown' "$out"
# Any id that is not a positive integer: left alone.
for bad in '"43694804x"' '""'; do
  mkdir -p "$tmp/rw-bad" && sed "/\"not-held\":/s/ruleset: [0-9]*/ruleset: $bad/" \
    "$repo_root/.github/scripts/required-workflow-runs.jq" >"$tmp/rw-bad/required-workflow-runs.jq"
  REQUIRED_WORKFLOW_RUNS_LIB=$tmp/rw-bad verdict_of '.'
  check "a required-workflow id of $bad: left alone" 'SKIP required-workflows-unknown' "$out"
done

verdict_of '.commits.nodes[0].commit.statusCheckRollup.contexts.totalCount = 500'
check 'more check rows than were read: unknown' 'SKIP checks-unreadable' "$out"

verdict_of '.removals.nodes = [
  {createdAt: "2026-11-24T11:00:00Z", reason: "failed_checks", beforeCommit: {checkSuites: {nodes: [{checkRuns: {nodes: [{name: "browser-test"}]}}]}}},
  {createdAt: "2026-11-24T12:00:00Z", reason: "failed_checks", beforeCommit: {checkSuites: {nodes: [{checkRuns: {nodes: [{name: "browser-test"}]}}]}}}]'
check 'the head failed the same required check in two queue builds: left alone' 'SKIP repeat-queue-failure' "$out"

verdict_of '.removals.nodes = [
  {createdAt: "2026-11-24T11:00:00Z", reason: "failed_checks", beforeCommit: {checkSuites: {nodes: [{checkRuns: {nodes: [{name: "browser-test"}]}}]}}},
  {createdAt: "2026-11-24T12:00:00Z", reason: "failed_checks", beforeCommit: {checkSuites: {nodes: [{checkRuns: {nodes: [{name: "browser-test"}]}}]}}}]
  | .labels.nodes += [{name: "requeue-ok"}]
  | .labelEvents.nodes = [{createdAt: "2026-11-24T12:30:00Z", label: {name: "requeue-ok"}}]'
check 'a repeat with requeue-ok added after it: back in, as the guard would let it' ENABLE "$out"

verdict_of '.removals.nodes = [
  {createdAt: "2026-11-24T08:00:00Z", reason: "failed_checks", beforeCommit: {checkSuites: {nodes: [{checkRuns: {nodes: [{name: "browser-test"}]}}]}}},
  {createdAt: "2026-11-24T12:00:00Z", reason: "failed_checks", beforeCommit: {checkSuites: {nodes: [{checkRuns: {nodes: [{name: "browser-test"}]}}]}}}]'
check 'one of the two failures was on the old head: back in' ENABLE "$out"

verdict_of '.removals.nodes = [
  {createdAt: "2026-11-24T11:00:00Z", reason: "failed_checks", beforeCommit: {checkSuites: {nodes: [{checkRuns: {nodes: [{name: "browser-test"}]}}]}}},
  {createdAt: "2026-11-24T12:00:00Z", reason: "failed_checks", beforeCommit: {checkSuites: {nodes: [{checkRuns: {nodes: [{name: "browser-test"}]}}]}}}]
  | .commits.nodes[0].commit.checkSuites.nodes = []'
check 'no head push time, so the repeat rule cannot be read: left alone' 'SKIP head-unknown' "$out"

verdict_of ".events.nodes = [
  {__typename: \"AutoMergeEnabledEvent\", createdAt: \"2026-11-24T10:10:00Z\", actor: $APP},
  {__typename: \"AddedToMergeQueueEvent\", createdAt: \"2026-11-24T10:11:00Z\", actor: $APP},
  {__typename: \"RemovedFromMergeQueueEvent\", createdAt: \"2026-11-24T10:30:00Z\", reason: \"merge_conflict\", actor: $BOT},
  {__typename: \"AutoMergeEnabledEvent\", createdAt: \"2026-11-24T10:40:00Z\", actor: {login: \"dorkos-merge-tail[bot]\"}},
  {__typename: \"AddedToMergeQueueEvent\", createdAt: \"2026-11-24T10:41:00Z\", actor: $APP},
  {__typename: \"RemovedFromMergeQueueEvent\", createdAt: \"2026-11-24T12:00:00Z\", reason: \"failed_checks\", actor: $BOT}]"
check 'this head already put back twice by the workflow: left alone' 'SKIP reentered-twice' "$out"

verdict_of ".events.nodes = [
  {__typename: \"AutoMergeEnabledEvent\", createdAt: \"2026-11-24T08:10:00Z\", actor: $APP},
  {__typename: \"RemovedFromMergeQueueEvent\", createdAt: \"2026-11-24T08:30:00Z\", reason: \"merge_conflict\", actor: $BOT},
  {__typename: \"AutoMergeEnabledEvent\", createdAt: \"2026-11-24T08:40:00Z\", actor: $APP},
  {__typename: \"AddedToMergeQueueEvent\", createdAt: \"2026-11-24T11:00:00Z\", actor: $ME},
  {__typename: \"RemovedFromMergeQueueEvent\", createdAt: \"2026-11-24T12:00:00Z\", reason: \"failed_checks\", actor: $BOT}]"
check 'two re-entries of the OLD head do not count against a new one' ENABLE "$out"

verdict_of ".events.nodes = [
  {__typename: \"AutoMergeEnabledEvent\", createdAt: \"2026-11-24T10:10:00Z\", actor: $APP},
  {__typename: \"AddedToMergeQueueEvent\", createdAt: \"2026-11-24T10:11:00Z\", actor: $APP},
  {__typename: \"RemovedFromMergeQueueEvent\", createdAt: \"2026-11-24T12:00:00Z\", reason: \"failed_checks\", actor: $BOT}]"
check 'put back once on this head: one more try' ENABLE "$out"

verdict_of '.autoMergeRequest = {enabledAt: "2026-11-24T12:05:00Z"}'
check 'auto-merge already on: nothing to do' 'SKIP auto-merge-on' "$out"

verdict_of '.mergeQueueEntry = {state: "AWAITING_CHECKS"}'
check 'already in the queue: nothing to do' 'SKIP queued' "$out"

verdict_of ".events.nodes += [{__typename: \"AutoMergeEnabledEvent\", createdAt: \"2026-11-24T12:10:00Z\", actor: $ME},
                              {__typename: \"AutoMergeDisabledEvent\", createdAt: \"2026-11-24T12:20:00Z\", actor: $ME}]"
check 'someone turned auto-merge on and off since: theirs' 'SKIP auto-merge-changed-since' "$out"

verdict_of '.commits.nodes[0].commit.checkSuites.nodes = [{createdAt: "2026-11-24T13:00:00Z"}]'
check 'the author merged main after the removal and the new head is green: back in' ENABLE "$out"

verdict_of '.isDraft = true'
check 'a draft: left alone' 'SKIP draft' "$out"

verdict_of '.baseRefName = "feature/x"'
check 'not into main: left alone' 'SKIP base-not-main' "$out"

verdict_of '.isCrossRepository = true'
check 'from a fork: a maintainer re-arms it, not this sweep' 'SKIP from-fork' "$out"

verdict_of 'del(.isCrossRepository)'
check 'origin unreadable: left alone' 'SKIP origin-unknown' "$out"

verdict_of '.events.nodes[2].reason = "merged"'
check 'a removal that is the merge itself is not an ejection' 'SKIP not-removed' "$out"

verdict_of ".events.nodes = [{__typename: \"AutoMergeEnabledEvent\", createdAt: \"2026-11-24T09:00:00Z\", actor: $ME}]"
check 'never queued: not this workflow'"'"'s' 'SKIP never-queued' "$out"

verdict_of 'del(.autoMergeRequest)'
check 'auto-merge state missing is not "off"' 'SKIP auto-merge-unknown' "$out"

verdict_of '.events = null'
check 'history unreadable: left alone' 'SKIP history-unknown' "$out"

verdict_of '.headRefOid = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"'
check 'the checks read are not for the current head: left alone' 'SKIP head-unknown' "$out"

base >"$tmp/pr.json"
out=$(REQUIRED_CHECKS=$tmp/nowhere.json bash "$SCRIPT" verdict "$tmp/pr.json" 2>&1)
check 'no required-check list: left alone' 'SKIP required-checks-unknown' "$out"

echo 'not json' >"$tmp/bad.json"
out=$(bash "$SCRIPT" verdict "$tmp/bad.json" 2>&1)
rc=$?
check 'unreadable payload: a skip' 'SKIP unreadable-payload' "$out"
check '... exit 2' 2 "$rc"

out=$(bash "$SCRIPT" comment "$HEAD")
check 'the note carries the per-head marker' yes "$(has "$out" "<!-- queue-reentry head=$HEAD -->")"
check 'the note asks for a merge of main' yes "$(has "$out" "merge \`main\` into the branch")"
check 'the note says auto-merge comes back by itself' yes "$(has "$out" 'Auto-merge comes back on by itself')"

out=$(bash "$SCRIPT" comment "$HEAD" conflicting)
check 'the auto-merge note carries the same per-head marker' yes "$(has "$out" "<!-- queue-reentry head=$HEAD -->")"
check 'the auto-merge note says nothing runs until it merges' yes "$(has "$out" 'GitHub runs no checks or review on it')"
check 'the auto-merge note asks for a merge, not a rebase' yes "$(has "$out" 'a normal merge, not a rebase')"
check 'the auto-merge note is not the ejection note' no "$(has "$out" 'merge queue took')"

out=$(bash "$SCRIPT" comment "$HEAD" sideways 2>&1)
rc=$?
check 'an unknown note kind: usage' 2 "$rc"

# --- conflict-verdict: auto-merge on but conflicting with main -----------------

# One node of the list read: waits on auto-merge, conflicts with main, never
# touched by the queue (GitHub runs nothing on it, so it never got that far).
conflict_of() { # jq filter applied to that node, then the verdict
  base | jq '.autoMergeRequest = {enabledAt: "2026-11-24T09:00:00Z"} | .mergeable = "CONFLICTING"
             | .events.nodes = [.events.nodes[0]]' | jq "$1" >"$tmp/node.json"
  out=$(bash "$SCRIPT" conflict-verdict "$tmp/node.json" 2>&1)
  rc=$?
}

conflict_of '.'
check 'auto-merge on, conflicting, never queued: ask the author' COMMENT "$out"
check '... exit 0' 0 "$rc"

conflict_of '.autoMergeRequest = null'
check 'auto-merge off and conflicting: not this path' 'SKIP auto-merge-off' "$out"

conflict_of 'del(.autoMergeRequest)'
check 'auto-merge state missing: left alone' 'SKIP auto-merge-unknown' "$out"

conflict_of '.isDraft = true'
check 'a draft with auto-merge on: left alone' 'SKIP draft' "$out"

conflict_of '.labels.nodes += [{name: "HOLD"}]'
check 'held, any case: left alone' 'SKIP held' "$out"

conflict_of '.labels.nodes += [{name: "wip"}]'
check 'wip is a hold too, the same set as the ejection path' 'SKIP held' "$out"

conflict_of '.labels = null'
check 'labels unreadable: left alone' 'SKIP labels-unreadable' "$out"

conflict_of '.mergeable = "UNKNOWN"'
check 'mergeability not computed yet: left to a later sweep' 'SKIP mergeability-unknown' "$out"

conflict_of '.mergeable = "MERGEABLE"'
check 'merges cleanly: nothing to say' 'SKIP merges-cleanly' "$out"

conflict_of '.baseRefName = "feature/x"'
check 'not into main: left alone' 'SKIP base-not-main' "$out"

conflict_of '.headRefOid = "nope"'
check 'no readable head: no marker to write, left alone' 'SKIP head-unknown' "$out"

out=$(bash "$SCRIPT" conflict-verdict "$tmp/bad.json" 2>&1)
rc=$?
check 'conflict-verdict, unreadable payload: a skip' 'SKIP unreadable-payload' "$out"
check '... exit 2' 2 "$rc"

# --- sweep against a stubbed gh -------------------------------------------------

fix=$tmp/fix
mkdir -p "$fix"
cat >"$tmp/gh" <<'EOF'
#!/usr/bin/env bash
# Answers queue-reentry.sh's reads from $FIX and logs every call.
args="$*"
number=
for a in "$@"; do case "$a" in number=*) number=${a#number=} ;; esac; done
case "$1 $2" in
  "api graphql")
    if [[ "$args" == *mutation* ]]; then
      for a in "$@"; do case "$a" in id=*) id=${a#id=} ;; head=*) head=${a#head=} ;; esac; done
      echo "ENABLE $id $head" >>"$GH_LOG"
      [[ "${FAKE_FAIL:-}" == enable ]] && { echo "enable refused" >&2; exit 1; }
      echo '{"data":{}}'
    elif [[ -n "$number" ]]; then
      echo "DETAIL $number" >>"$GH_LOG"
      # Each check run's workflow id, event and suite time, and each suite's,
      # so a newer empty run of the same workflow is seen (required-check-state.jq).
      [[ "$args" == *"checkSuites(first:50){ nodes{ createdAt workflowRun{ event workflow{ databaseId } } } }"*"... on CheckRun{"*"checkSuite{ createdAt workflowRun{ event workflow{ databaseId } } }"* ]] && echo "DETAIL-WORKFLOW-IDS" >>"$GH_LOG"
      jq '{data: {repository: {pullRequest: .}}}' "$FIX/pr-$number.json"
    else
      echo "LIST" >>"$GH_LOG"
      [[ "${FAKE_FAIL:-}" == list ]] && { echo "HTTP 502" >&2; exit 1; }
      cat "$FIX/list.json"
    fi
    ;;
  "api --paginate")
    n=$(sed -E 's#.*/issues/([0-9]+)/comments.*#\1#' <<<"$3")
    echo "COMMENTS $n" >>"$GH_LOG"
    [[ "${FAKE_FAIL:-}" == comments ]] && exit 1
    cat "$FIX/comments-$n.txt" 2>/dev/null || :
    ;;
  "pr comment")
    n=$3
    echo "POST $n" >>"$GH_LOG"
    while [[ $# -gt 0 ]]; do [[ "$1" == --body-file ]] && cat "$2" >>"$FIX/comments-$n.txt"; shift; done
    ;;
  *) echo "stub gh: unexpected $args" >&2; exit 1 ;;
esac
EOF
chmod +x "$tmp/gh"
export GH="$tmp/gh" GH_LOG="$tmp/gh.log" FIX="$fix" REPO=made-up/repo REENTRY_RETRY_DELAY=0

# Open pull requests: #1 green and ejected, #2 ejected and conflicting, #3
# already has auto-merge on (the list read alone rules it out). The rest were
# never queued: #4 waits on auto-merge and conflicts with main; #5 conflicts
# with auto-merge off; #6 is a draft, #7 held and #8 not yet computed, each
# with auto-merge on and otherwise like #4; #9 like #4, but its head already
# has the ejection note.
E=eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee
F=ffffffffffffffffffffffffffffffffffffffff
base | jq '.number = 1 | .id = "PR_1"' >"$fix/pr-1.json"
base | jq '.number = 2 | .id = "PR_2" | .mergeable = "CONFLICTING" | .headRefOid = "cccccccccccccccccccccccccccccccccccccccc"' >"$fix/pr-2.json"
base | jq '.number = 3 | .id = "PR_3" | .autoMergeRequest = {enabledAt: "x"}' >"$fix/pr-3.json"
waiting() { # number, extra jq filter
  base | jq --argjson n "$1" --arg e "$E" '.number = $n | .id = "PR_\($n)" | .headRefOid = $e
    | .autoMergeRequest = {enabledAt: "2026-11-24T09:00:00Z"} | .mergeable = "CONFLICTING"
    | .events.nodes = [.events.nodes[0]]' | jq "$2" >"$fix/pr-$1.json"
}
waiting 4 '.'
waiting 5 '.autoMergeRequest = null'
waiting 6 '.isDraft = true'
waiting 7 '.labels.nodes += [{name: "hold"}]'
waiting 8 '.mergeable = "UNKNOWN"'
waiting 9 '.'
bash "$SCRIPT" comment "$E" ejected >"$fix/comments-9.txt"
relist() {
  jq -s '{data: {repository: {pullRequests: {pageInfo: {hasNextPage: false}, nodes: .}}}}' \
    "$fix"/pr-[1-9].json >"$fix/list.json"
}
relist

sweep() {
  : >"$GH_LOG"
  out=$(bash "$SCRIPT" sweep "$@" 2>&1)
  rc=$?
  log=$(cat "$GH_LOG")
}

sweep --dry-run
check 'dry run: exit 0' 0 "$rc"
check 'dry run: #1 would come back' yes "$(has "$out" 'PR #1 -> ENABLE (dry run')"
check "dry run: each check run's workflow id is read" yes "$(has "$log" DETAIL-WORKFLOW-IDS)"
check 'dry run: #2 would be asked' yes "$(has "$out" 'PR #2 -> COMMENT ejected (dry run')"
check 'dry run: #4 would be told nothing runs' yes "$(has "$out" 'PR #4 -> COMMENT conflicting (dry run')"
check 'dry run: nothing enabled' no "$(has "$log" ENABLE)"
check 'dry run: nothing posted' no "$(has "$log" POST)"

sweep
check 'sweep: exit 0' 0 "$rc"
check 'sweep: #1 auto-merge on, pinned to the head it judged' yes "$(has "$log" "ENABLE PR_1 $HEAD")"
check 'sweep: #2 asked once' 1 "$(grep -c '^POST 2$' <<<"$log")"
check 'sweep: the note carries #2'"'"'s head' yes "$(has "$(cat "$fix/comments-2.txt")" 'head=cccccccccccccccccccccccccccccccccccccccc')"
check 'sweep: #3 not read in detail' no "$(has "$log" 'DETAIL 3')"
check 'sweep: #2 never enabled' no "$(has "$log" 'ENABLE PR_2')"
check 'sweep: #2 got the ejection note' yes "$(has "$(cat "$fix/comments-2.txt")" 'merge queue took')"
check 'sweep: auto-merge on and conflicting (#4): told once' 1 "$(grep -c '^POST 4$' <<<"$log")"
check 'sweep: #4 got the no-checks note' yes "$(has "$(cat "$fix/comments-4.txt")" 'GitHub runs no checks or review on it')"
check 'sweep: #4 note carries its head' yes "$(has "$(cat "$fix/comments-4.txt")" "head=$E")"
check 'sweep: #4 read from the list alone' no "$(has "$log" 'DETAIL 4')"
check 'sweep: #4 auto-merge not touched' no "$(has "$log" 'ENABLE PR_4')"
check 'sweep: auto-merge off, conflicting, not ejected (#5): nothing' no "$(has "$log" ' 5')"
check 'sweep: draft (#6): nothing' no "$(has "$log" ' 6')"
check 'sweep: held (#7): nothing' no "$(has "$log" ' 7')"
check 'sweep: mergeability unknown (#8): nothing, and no retries' no "$(has "$log" ' 8')"
check 'sweep: one list read' 1 "$(grep -c '^LIST$' <<<"$log")"
check 'sweep: a head the ejection note already told (#9): no second note' no "$(has "$log" 'POST 9')"
check 'sweep: says so' yes "$(has "$out" 'PR #9 -> SKIP conflict-already-told')"
check 'sweep: counts the waiting conflicts' yes "$(has "$out" 'Auto-merge on but conflicting with main: 2; mergeability not known yet: 1')"

sweep
check 'second sweep: no second note on the same head' no "$(has "$log" 'POST 2')"
check 'second sweep: #4 not told again on the same head' no "$(has "$log" 'POST 4')"
check 'second sweep: says why' yes "$(has "$out" 'PR #2 -> SKIP conflict-already-told')"

jq '.headRefOid = "dddddddddddddddddddddddddddddddddddddddd"' "$fix/pr-2.json" >"$fix/x" && mv "$fix/x" "$fix/pr-2.json"
jq --arg f "$F" '.headRefOid = $f' "$fix/pr-4.json" >"$fix/x" && mv "$fix/x" "$fix/pr-4.json"
relist
sweep
check 'a new head that still conflicts: asked again, once' 1 "$(grep -c '^POST 2$' <<<"$log")"
check 'auto-merge on, a new head still conflicting: told again, once' 1 "$(grep -c '^POST 4$' <<<"$log")"
check '... with the new head in the marker' yes "$(has "$(cat "$fix/comments-4.txt")" "head=$F")"

FAKE_FAIL=comments sweep
check 'comments unreadable: no note' no "$(has "$log" POST)"
check '... a warning' yes "$(has "$out" '::warning::queue-reentry: PR #2')"
check '... still exit 0' 0 "$rc"

FAKE_FAIL=enable sweep
check 'enable refused: a warning, not a red run' yes "$(has "$out" '::warning::queue-reentry: PR #1: could not turn auto-merge back on')"
check '... exit 0' 0 "$rc"

FAKE_FAIL=list sweep
check 'list unreadable: a warning' yes "$(has "$out" '::warning::queue-reentry: could not list open pull requests')"
check '... no detail reads' no "$(has "$log" DETAIL)"
check '... exit 0' 0 "$rc"

rm "$fix/pr-1.json"
sweep
check 'a pull request that cannot be read: a warning' yes "$(has "$out" '::warning::queue-reentry: PR #1: could not read the pull request')"
check '... exit 0' 0 "$rc"

base | jq '.number = 1 | .id = "PR_1" | .mergeable = "UNKNOWN"' >"$fix/pr-1.json"
sweep
check 'mergeability still unknown: asked three times, then left' 3 "$(grep -c '^DETAIL 1$' <<<"$log")"
check '... and not enabled' no "$(has "$log" 'ENABLE PR_1')"

out=$(REQUIRED_CHECKS=$tmp/nowhere.json bash "$SCRIPT" sweep 2>&1)
check 'no required-check list: a warning, nothing swept' yes "$(has "$out" '::warning::queue-reentry: could not read the required checks')"

out=$(REPO='' bash "$SCRIPT" sweep 2>&1)
rc=$?
check 'no REPO: a warning, exit 0' "yes 0" "$(has "$out" '::warning::') $rc"

echo
echo "queue-reentry fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
