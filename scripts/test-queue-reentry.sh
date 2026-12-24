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
      {__typename: "AutoMergeEnabledEvent", createdAt: "2026-11-24T09:00:00Z", actor: {login: "daltonpryce"}},
      {__typename: "AddedToMergeQueueEvent", createdAt: "2026-11-24T11:00:00Z", actor: {login: "daltonpryce"}},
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
ME='{login: "daltonpryce"}'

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

verdict_of '.commits.nodes[0].commit.checkSuites.nodes += [{createdAt: "2026-11-24T11:30:00Z", workflowRun: {event: "pull_request", workflow: {databaseId: 102}}}]
            | (.commits.nodes[0].commit.statusCheckRollup.contexts.nodes[] | select(.name == "lint"))
              += {checkSuite: {createdAt: "2026-11-24T10:00:00Z", workflowRun: {event: "pull_request", workflow: {databaseId: 102}}}}'
check 'green only on an older run of its workflow (#4054): not green' 'SKIP checks-pending' "$out"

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
  {__typename: \"RemovedFromMergeQueueEvent\", createdAt: \"2026-11-24T09:30:00Z\", reason: \"failed_checks\", actor: $BOT},
  {__typename: \"AutoMergeEnabledEvent\", createdAt: \"2026-11-24T10:10:00Z\", actor: $APP},
  {__typename: \"AddedToMergeQueueEvent\", createdAt: \"2026-11-24T10:11:00Z\", actor: $APP},
  {__typename: \"RemovedFromMergeQueueEvent\", createdAt: \"2026-11-24T10:30:00Z\", reason: \"merge_conflict\", actor: $BOT},
  {__typename: \"AutoMergeEnabledEvent\", createdAt: \"2026-11-24T10:40:00Z\", actor: {login: \"dorkos-merge-tail[bot]\"}},
  {__typename: \"AddedToMergeQueueEvent\", createdAt: \"2026-11-24T10:41:00Z\", actor: $APP},
  {__typename: \"RemovedFromMergeQueueEvent\", createdAt: \"2026-11-24T12:00:00Z\", reason: \"failed_checks\", actor: $BOT}]"
check 'this head already put back twice by the workflow: left alone' 'SKIP reentered-twice' "$out"

# The Dependabot path arms at open as the same app; that is not a re-entry.
verdict_of ".events.nodes = [
  {__typename: \"AutoMergeEnabledEvent\", createdAt: \"2026-11-24T10:10:00Z\", actor: $APP},
  {__typename: \"AddedToMergeQueueEvent\", createdAt: \"2026-11-24T10:11:00Z\", actor: $APP},
  {__typename: \"RemovedFromMergeQueueEvent\", createdAt: \"2026-11-24T10:30:00Z\", reason: \"merge_conflict\", actor: $BOT},
  {__typename: \"AutoMergeEnabledEvent\", createdAt: \"2026-11-24T10:40:00Z\", actor: $APP},
  {__typename: \"AddedToMergeQueueEvent\", createdAt: \"2026-11-24T10:41:00Z\", actor: $APP},
  {__typename: \"RemovedFromMergeQueueEvent\", createdAt: \"2026-11-24T12:00:00Z\", reason: \"failed_checks\", actor: $BOT}]"
check 'armed at open by the app, then put back once: one more try' ENABLE "$out"
verdict_of ".events.nodes = [
  {__typename: \"AutoMergeEnabledEvent\", createdAt: \"2026-11-24T10:10:00Z\", actor: $APP},
  {__typename: \"AddedToMergeQueueEvent\", createdAt: \"2026-11-24T10:11:00Z\", actor: $APP},
  {__typename: \"RemovedFromMergeQueueEvent\", createdAt: \"2026-11-24T10:30:00Z\", reason: \"merge_conflict\", actor: $BOT},
  {__typename: \"AutoMergeEnabledEvent\", createdAt: \"2026-11-24T10:40:00Z\", actor: $APP},
  {__typename: \"AddedToMergeQueueEvent\", createdAt: \"2026-11-24T10:41:00Z\", actor: $APP},
  {__typename: \"RemovedFromMergeQueueEvent\", createdAt: \"2026-11-24T11:00:00Z\", reason: \"merge_conflict\", actor: $BOT},
  {__typename: \"AutoMergeEnabledEvent\", createdAt: \"2026-11-24T11:10:00Z\", actor: $APP},
  {__typename: \"AddedToMergeQueueEvent\", createdAt: \"2026-11-24T11:11:00Z\", actor: $APP},
  {__typename: \"RemovedFromMergeQueueEvent\", createdAt: \"2026-11-24T12:00:00Z\", reason: \"failed_checks\", actor: $BOT}]"
check 'armed at open by the app, then put back twice: left alone' 'SKIP reentered-twice' "$out"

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
    if [[ "$args" == *enqueuePullRequest* ]]; then
      for a in "$@"; do case "$a" in id=*) id=${a#id=} ;; head=*) head=${a#head=} ;; esac; done
      [[ "$args" == *"expectedHeadOid:\$head"* && "$args" != *jump* ]] || head="unpinned"
      echo "ENQUEUE $id $head" >>"$GH_LOG"
      [[ " ${FAKE_REFUSE:-} " == *" $id "* ]] && { echo 'gh: Required status check "release-window" is expected.' >&2; exit 1; }
      echo '{"data":{}}'
    elif [[ "$args" == *mutation* ]]; then
      for a in "$@"; do case "$a" in id=*) id=${a#id=} ;; head=*) head=${a#head=} ;; esac; done
      [[ "$args" == *"expectedHeadOid:\$head"* ]] || head="unpinned"
      echo "ENABLE $id $head" >>"$GH_LOG"
      [[ "${FAKE_FAIL:-}" == enable ]] && { echo "enable refused" >&2; exit 1; }
      echo '{"data":{}}'
    elif [[ -n "$number" && "$args" == *"pullRequest(number:\$number){ isInMergeQueue }"* ]]; then
      echo "QUEUED? $number" >>"$GH_LOG"
      q=false; [[ " ${FAKE_NOW_QUEUED:-} " == *" $number "* ]] && q=true
      echo "{\"data\":{\"repository\":{\"pullRequest\":{\"isInMergeQueue\":$q}}}}"
    elif [[ -n "$number" && "$args" == *"author{ __typename login }"* ]]; then
      echo "ARMREAD $number" >>"$GH_LOG"
      jq '{data: {repository: {pullRequest: .}}}' "$FIX/pr-$number.json"
    elif [[ -n "$number" && "$args" == *isRequired* ]]; then
      echo "STUCK $number" >>"$GH_LOG"
      jq '{data: {repository: {pullRequest: .}}}' "$FIX/pr-$number.json"
    elif [[ -n "$number" ]]; then
      echo "DETAIL $number" >>"$GH_LOG"
      [[ "$args" == *"... on CheckRun{"*"checkSuite{ createdAt workflowRun{ event workflow{ databaseId } } }"* ]] && echo "DETAIL-WORKFLOW-IDS" >>"$GH_LOG"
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
  "api -X")
    id=$(sed -E 's#.*/actions/runs/([0-9]+)/rerun$#\1#' <<<"$4")
    echo "RERUN $id token=${GH_TOKEN:-}" >>"$GH_LOG"
    [[ "${FAKE_FAIL:-}" == rerun ]] && { echo "HTTP 403: Resource not accessible by integration" >&2; exit 1; }
    :
    ;;
  "api repos/"*"/actions/runs/"*)
    id=${2##*/}
    echo "RUNREAD $id token=${GH_TOKEN:-}" >>"$GH_LOG"
    cat "$FIX/run-$id.txt" 2>/dev/null || exit 1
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
check "dry run: each check run's workflow id, event and suite time are read" yes "$(has "$log" DETAIL-WORKFLOW-IDS)"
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

# --- stuck-verdict: auto-merge on, every required check green, never queued ----

# The Dec 5 pattern: auto-merge on since 06:11 (two days before the reading),
# every required check green since 06:30, merge state CLEAN, not in the queue.
NOW=$(jq -n '"2026-12-07T12:00:00Z" | fromdateiso8601')
export QUEUE_REENTRY_NOW=$NOW
stuck_base() {
  base | jq '.autoMergeRequest = {enabledAt: "2026-12-05T06:11:00Z", enabledBy: {login: "daltonpryce"}}
    | .isInMergeQueue = false | .mergeStateStatus = "CLEAN"
    | .events.nodes = [{__typename: "AutoMergeEnabledEvent", createdAt: "2026-12-05T06:11:00Z", actor: {login: "daltonpryce"}}]
    | .commits.nodes[0].commit.checkSuites = {totalCount: 1, nodes: [
        {createdAt: "2026-12-05T06:12:00Z", workflowRun: {event: "pull_request", workflow: {databaseId: 102}}}]}
    | .commits.nodes[0].commit.statusCheckRollup.contexts.nodes |= map(
        if .__typename == "CheckRun" then . + {isRequired: true, completedAt: "2026-12-05T06:30:00Z"}
        else . + {isRequired: false} end
        | if .name == "lint" then . + {checkSuite: {createdAt: "2026-12-05T06:12:00Z",
            workflowRun: {event: "pull_request", workflow: {databaseId: 102}}}} else . end)
    | del(.removals, .labelEvents)'
}
ADDC='.commits.nodes[0].commit.statusCheckRollup.contexts'
stuck_of() { # jq filter applied to stuck_base(), then the verdict (and comments file, if any)
  stuck_base | jq --argjson rw "$RW" 'def wf($id): {checkSuite: {workflowRun: {workflow: {databaseId: $id}}}};'"$1" >"$tmp/stuck.json"
  out=$(bash "$SCRIPT" stuck-verdict "$tmp/stuck.json" ${2:+"$2"} 2>&1)
  rc=$?
}

stuck_of '.'
check 'stuck: auto-merge on two days, all required green, CLEAN, not queued: enqueue' ENQUEUE "$out"
check '... exit 0' 0 "$rc"
stuck_of '.mergeStateStatus = "BLOCKED"'
check 'stuck: BLOCKED with every required check green (#4968): enqueue' ENQUEUE "$out"
stuck_of '.mergeStateStatus = "HAS_HOOKS"'
check 'stuck: HAS_HOOKS: enqueue' ENQUEUE "$out"
stuck_of '.mergeStateStatus = "BEHIND"'
check 'stuck: BEHIND: left alone' 'SKIP merge-state-behind' "$out"
stuck_of 'del(.mergeStateStatus)'
check 'stuck: merge state unreadable: left alone' 'SKIP merge-state-unknown' "$out"
stuck_of ".mergeStateStatus = \"UNSTABLE\" | $ADDC.nodes += [{__typename: \"CheckRun\", name: \"community-pg\", status: \"COMPLETED\", conclusion: \"FAILURE\", startedAt: \"2026-12-05T06:20:00Z\", completedAt: \"2026-12-05T06:25:00Z\", isRequired: false}] | $ADDC.totalCount += 1"
check 'stuck: a check that is not required failing, required all green (UNSTABLE): enqueue' ENQUEUE "$out"
stuck_of '.isDraft = true'
check 'stuck: a draft: left alone' 'SKIP draft' "$out"
stuck_of '.isCrossRepository = true'
check 'stuck: from a fork: left alone' 'SKIP from-fork' "$out"
stuck_of '.labels.nodes += [{name: "Hold"}]'
check 'stuck: held: left alone' 'SKIP held' "$out"
stuck_of '.autoMergeRequest.enabledAt = "2026-12-07T11:40:00Z"'
check 'stuck: auto-merge on for 20 minutes: GitHub may still queue it' 'SKIP auto-merge-recent' "$out"
stuck_of '.autoMergeRequest.enabledAt = "2026-12-07T11:15:00Z"'
check 'stuck: auto-merge on for 45 minutes: enqueue' ENQUEUE "$out"
STUCK_MINUTES=60 stuck_of '.autoMergeRequest.enabledAt = "2026-12-07T11:15:00Z"'
check 'stuck: STUCK_MINUTES=60 and 45 minutes: left alone' 'SKIP auto-merge-recent' "$out"
STUCK_MINUTES=1h stuck_of '.autoMergeRequest.enabledAt = "2026-12-07T11:15:00Z"'
check 'stuck: STUCK_MINUTES not a whole number: the default 30' ENQUEUE "$out"
stuck_of '.autoMergeRequest.enabledAt = "yesterday"'
check 'stuck: arming time unreadable: left alone' 'SKIP auto-merge-time-unknown' "$out"
stuck_of '.autoMergeRequest = null'
check 'stuck: auto-merge off: not this path' 'SKIP auto-merge-off' "$out"
stuck_of '.isInMergeQueue = true'
check 'stuck: already in the queue: nothing to do' 'SKIP queued' "$out"
stuck_of '.mergeQueueEntry = {state: "QUEUED"}'
check 'stuck: a queue entry: nothing to do' 'SKIP queued' "$out"
stuck_of 'del(.isInMergeQueue)'
check 'stuck: queue state unreadable: left alone' 'SKIP queue-entry-unknown' "$out"
stuck_of "($ADDC.nodes[] | select(.name == \"test\")) |= (.status = \"IN_PROGRESS\" | .conclusion = null | .completedAt = null)"
check 'stuck: a required check pending: a later sweep' 'SKIP checks-pending' "$out"
stuck_of "($ADDC.nodes[] | select(.name == \"lint\") | .conclusion) = \"FAILURE\""
check 'stuck: a required check failing: left alone' 'SKIP failing-checks' "$out"
stuck_of "del($ADDC.nodes[] | select(.name == \"lint\")) | $ADDC.totalCount -= 1"
check 'stuck: a required check missing: left alone' 'SKIP checks-missing' "$out"
stuck_of "$ADDC.nodes += [{__typename: \"CheckRun\", name: \"only-github-requires-this\", status: \"QUEUED\", conclusion: null, startedAt: null, isRequired: true}] | $ADDC.totalCount += 1"
check 'stuck: a check GitHub marks required, not in the list, pending: left alone' 'SKIP checks-pending' "$out"
stuck_of "$ADDC.nodes += [{__typename: \"StatusContext\", context: \"ext-required\", state: \"FAILURE\", createdAt: \"2026-12-05T06:20:00Z\", isRequired: true}] | $ADDC.totalCount += 1"
check 'stuck: a required commit status failing: left alone' 'SKIP failing-checks' "$out"
stuck_of "$ADDC.totalCount = 500"
check 'stuck: more check rows than were read: left alone' 'SKIP checks-unreadable' "$out"
stuck_of "($ADDC.nodes[] | select(.name == \"test\") | .completedAt) = \"2026-12-07T11:55:00Z\""
check 'stuck: the last required check went green 5 minutes ago: GitHub has its chance' 'SKIP checks-just-green' "$out"
stuck_of "($ADDC.nodes[] | select(.name == \"test\")) |= del(.completedAt)"
check 'stuck: when a required check finished is unreadable: left alone' 'SKIP checks-time-unknown' "$out"
stuck_of '.mergeable = "CONFLICTING"'
check 'stuck: conflicting: the conflict note path, not this one' 'SKIP conflicting' "$out"
stuck_of '.mergeable = "UNKNOWN"'
check 'stuck: mergeability unknown: a later sweep' 'SKIP mergeability-unknown' "$out"
stuck_of '.headRefOid = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"'
check 'stuck: the checks read are not for the current head: left alone' 'SKIP head-unknown' "$out"
stuck_of ".events.nodes += [{__typename: \"AutoMergeDisabledEvent\", createdAt: \"2026-12-06T10:00:00Z\", reason: \"Manually disabled by user\", actor: $ME}]"
check 'stuck: a person turned auto-merge off since it was armed: theirs' 'SKIP changed-by-hand-since' "$out"
stuck_of ".events.nodes += [{__typename: \"AddedToMergeQueueEvent\", createdAt: \"2026-12-06T10:00:00Z\", actor: $ME}, {__typename: \"RemovedFromMergeQueueEvent\", createdAt: \"2026-12-06T10:05:00Z\", reason: \"manually removed\", actor: $ME}]"
check 'stuck: a person dequeued it since it was armed: theirs' 'SKIP changed-by-hand-since' "$out"
stuck_of ".events.nodes += [{__typename: \"RemovedFromMergeQueueEvent\", createdAt: \"2026-12-06T10:05:00Z\", reason: \"failed_checks\", actor: $BOT}]"
check 'stuck: the queue took it out since it was armed: not the app, so left alone' 'SKIP changed-by-hand-since' "$out"
stuck_of ".events.nodes += [{__typename: \"RemovedFromMergeQueueEvent\", createdAt: \"2026-12-06T10:05:00Z\", reason: \"manually removed\", actor: {login: \"dorkos-merge-tail[bot]\"}}]"
check 'stuck: the merge-tail app took it out since: may enqueue' ENQUEUE "$out"
stuck_of ".events.nodes += [{__typename: \"AutoMergeDisabledEvent\", createdAt: \"2026-12-06T10:00:00Z\", actor: null}]"
check 'stuck: auto-merge turned off by an unreadable actor: counts as a person' 'SKIP changed-by-hand-since' "$out"
stuck_of ".events.nodes = [{__typename: \"AutoMergeDisabledEvent\", createdAt: \"2026-12-05T06:00:00Z\", actor: $ME}, .events.nodes[0]]"
check 'stuck: turned off BEFORE the current arming: does not count' ENQUEUE "$out"
stuck_of '.events = null'
check 'stuck: history unreadable: left alone' 'SKIP history-unknown' "$out"
stuck_of "($ADDC.nodes[] | select(.name == \"not-held\") | .conclusion) = \"CANCELLED\""
check 'stuck: a required check cancelled: not green' 'SKIP failing-checks' "$out"
SUITES='.commits.nodes[0].commit.checkSuites'
# #4054: the newest run of lint's workflow on this head has no lint job yet.
stuck_of "$SUITES.nodes += [{createdAt: \"2026-12-06T09:00:00Z\", workflowRun: {event: \"pull_request\", workflow: {databaseId: 102}}}] | $SUITES.totalCount += 1"
check 'stuck: green only on an older run of its workflow (#4054): not green' 'SKIP checks-pending' "$out"
stuck_of "$SUITES.nodes += [{createdAt: \"2026-12-06T09:00:00Z\", workflowRun: {event: \"merge_group\", workflow: {databaseId: 102}}}] | $SUITES.totalCount += 1"
check 'stuck: a newer run of that workflow for another event: still green' ENQUEUE "$out"
stuck_of "$SUITES.totalCount = 80"
check 'stuck: more check suites than were read: left alone' 'SKIP checks-unreadable' "$out"
stuck_of '.state = "CLOSED"'
check 'stuck: closed: left alone' 'SKIP not-open' "$out"
stuck_of '.baseRefName = "release"'
check 'stuck: not into main: left alone' 'SKIP base-not-main' "$out"
stuck_of 'del(.autoMergeRequest)'
check 'stuck: auto-merge not read: left alone' 'SKIP auto-merge-unknown' "$out"

bash "$SCRIPT" comment "$HEAD" enqueued >"$tmp/nudged.txt"
stuck_of '.' "$tmp/nudged.txt"
check 'stuck: this head already nudged: one try a head' 'SKIP already-nudged' "$out"
bash "$SCRIPT" comment "$HEAD" enqueue-failed >"$tmp/nudged.txt"
stuck_of '.' "$tmp/nudged.txt"
check 'stuck: a failed try counts as the one try' 'SKIP already-nudged' "$out"
bash "$SCRIPT" comment "$HEAD" ejected >"$tmp/told.txt"
stuck_of '.' "$tmp/told.txt"
check 'stuck: the merge-main marker is not the enqueue marker' ENQUEUE "$out"
bash "$SCRIPT" comment "$E" enqueued >"$tmp/nudged.txt"
stuck_of '.' "$tmp/nudged.txt"
check 'stuck: a nudge of an older head does not count' ENQUEUE "$out"
REQUIRED_CHECKS=$tmp/nowhere.json stuck_of '.'
check 'stuck: no required-check list: left alone' 'SKIP required-checks-unknown' "$out"

out=$(bash "$SCRIPT" stuck-verdict "$tmp/bad.json" 2>&1)
rc=$?
check 'stuck-verdict, unreadable payload: a skip' 'SKIP unreadable-payload' "$out"
check '... exit 2' 2 "$rc"

out=$(bash "$SCRIPT" comment "$HEAD" enqueued)
check 'the enqueue note carries its own per-head marker' yes "$(has "$out" "<!-- queue-reentry enqueue head=$HEAD -->")"
check '... and not the merge-main marker' no "$(has "$out" "<!-- queue-reentry head=")"

# --- sweep: the stuck-green path ----------------------------------------------

# #21 the Dec 5 pattern; #22 armed 20 minutes ago (ruled out by the list);
# #23 a required check still running; #24 BLOCKED with every required check
# green, armed earlier than #21.
fix=$tmp/fix-stuck
mkdir -p "$fix"
export FIX=$fix
stuck_base | jq '.number = 21 | .id = "PR_21"' >"$fix/pr-21.json"
stuck_base | jq '.number = 22 | .id = "PR_22" | .autoMergeRequest.enabledAt = "2026-12-07T11:40:00Z"' >"$fix/pr-22.json"
stuck_base | jq ".number = 23 | .id = \"PR_23\" | ($ADDC.nodes[] | select(.name == \"test\")) |= (.status = \"IN_PROGRESS\" | .conclusion = null)" >"$fix/pr-23.json"
stuck_base | jq '.number = 24 | .id = "PR_24" | .mergeStateStatus = "BLOCKED" | .autoMergeRequest.enabledAt = "2026-12-02T01:03:17Z"' >"$fix/pr-24.json"
relist_all() {
  jq -s '{data: {repository: {pullRequests: {pageInfo: {hasNextPage: false}, nodes: .}}}}' \
    "$fix"/pr-*.json >"$fix/list.json"
}
relist_all

sweep --dry-run
check 'stuck dry run: #21 would be queued, with who armed it' yes "$(has "$out" 'PR #21 -> ENQUEUE: auto-merge armed by daltonpryce at 2026-12-05T06:11:00Z, head '"$HEAD"' (dry run: not queued)')"
check 'stuck dry run: nothing queued' no "$(has "$log" ENQUEUE)"
check 'stuck dry run: nothing posted' no "$(has "$log" POST)"

sweep
check 'stuck sweep: exit 0' 0 "$rc"
check 'stuck sweep: #21 queued once, pinned to the head it judged' 1 "$(grep -cx "ENQUEUE PR_21 $HEAD" <<<"$log")"
check 'stuck sweep: #24 (BLOCKED, all green) queued once' 1 "$(grep -cx "ENQUEUE PR_24 $HEAD" <<<"$log")"
check 'stuck sweep: oldest arming first' "24 21" "$(grep '^ENQUEUE' <<<"$log" | sed -E 's/ENQUEUE PR_([0-9]+).*/\1/' | tr '\n' ' ' | sed 's/ $//')"
check 'stuck sweep: logs who armed it before the call' yes "$(has "$out" 'PR #21 -> ENQUEUE: auto-merge armed by daltonpryce at 2026-12-05T06:11:00Z')"
check 'stuck sweep: #21 marker written' yes "$(has "$(cat "$fix/comments-21.txt")" "<!-- queue-reentry enqueue head=$HEAD -->")"
check 'stuck sweep: #22 armed 20 minutes ago: not even read' no "$(has "$log" 'STUCK 22')"
check 'stuck sweep: #23 read, a check still running: not queued' "yes no" "$(has "$log" 'STUCK 23') $(has "$log" 'PR_23')"
check 'stuck sweep: says why for #23' yes "$(has "$out" 'PR #23 -> SKIP checks-pending')"
check 'stuck sweep: the ejection path did not read them' no "$(has "$log" 'DETAIL')"
check 'stuck sweep: auto-merge never touched' no "$(has "$log" 'ENABLE')"
check 'stuck sweep: counted' yes "$(has "$out" 'put in the queue: 2')"

sweep
check 'second stuck sweep: no second try on the same head' no "$(has "$log" ENQUEUE)"
check '... no second note' no "$(has "$log" POST)"
check '... says why' yes "$(has "$out" 'PR #21 -> SKIP already-nudged')"

newhead() { # number, sha
  jq --arg f "$2" '.headRefOid = $f | .commits.nodes[0].commit.oid = $f' "$fix/pr-$1.json" >"$fix/x" && mv "$fix/x" "$fix/pr-$1.json"
}
newhead 21 "$F"
newhead 24 "$F"
relist_all
FAKE_REFUSE=PR_24 sweep
check 'enqueue refused: the fixed warning line' yes "$(has "$out" "::warning title=queue-reentry::stuck-green enqueue failed #24 head=$F")"
check "... then GitHub's error" yes "$(has "$out" 'PR #24: gh: Required status check "release-window" is expected.')"
check '... tried once' 1 "$(grep -c '^ENQUEUE PR_24' <<<"$log")"
check '... and keeps going with the others' 1 "$(grep -cx "ENQUEUE PR_21 $F" <<<"$log")"
check '... exit 0' 0 "$rc"
check '... the note says to turn auto-merge off and on' yes "$(has "$(cat "$fix/comments-24.txt")" 'Turn auto-merge off and on again')"
check '... and carries the new head marker' yes "$(has "$(cat "$fix/comments-24.txt")" "<!-- queue-reentry enqueue head=$F -->")"
sweep
check 'after a refused try: no retry on the same head' no "$(has "$log" 'ENQUEUE PR_24')"

G=9999999999999999999999999999999999999999
newhead 21 "$G"
relist_all
FAKE_REFUSE=PR_21 FAKE_NOW_QUEUED=21 sweep
check 'GitHub queued it by itself meanwhile: not a refusal' no "$(has "$out" 'enqueue failed #21')"
check '... and says so' yes "$(has "$out" 'PR #21 -> already in the queue')"
check '... and leaves no note' no "$(has "$log" 'POST 21')"
check '... exit 0' 0 "$rc"

FAKE_FAIL=comments sweep
check 'stuck: comments unreadable: not queued' no "$(has "$log" ENQUEUE)"
check '... exit 0' 0 "$rc"

# Seven stuck at once: five tries a sweep, the rest named for the next.
fix=$tmp/fix-cap
mkdir -p "$fix"
export FIX=$fix
for n in 31 32 33 34 35 36 37; do
  stuck_base | jq --argjson n "$n" '.number = $n | .id = "PR_\($n)" | .autoMergeRequest.enabledAt = "2026-12-05T06:\($n):00Z"' >"$fix/pr-$n.json"
done
relist_all
STUCK_MAX_PER_SWEEP=2 sweep --dry-run
check 'cap of 2 (dry run): two would be queued' 2 "$(grep -c 'dry run: not queued' <<<"$out")"
check '... the rest deferred by name' yes "$(has "$out" 'deferred: #33 #34 #35 #36 #37')"
STUCK_MAX_PER_SWEEP=five sweep --dry-run
check 'cap not a whole number: a warning' yes "$(has "$out" '::warning::queue-reentry: not whole numbers, so the defaults are used: STUCK_MAX_PER_SWEEP')"
check '... and the default 5' 5 "$(grep -c 'dry run: not queued' <<<"$out")"
sweep
check '7 eligible: 5 queued' 5 "$(grep -c '^ENQUEUE' <<<"$log")"
check '... the 2 newest deferred to the next sweep' yes "$(has "$out" 'deferred: #36 #37')"
check '... and left without a note' "no no" "$(has "$log" 'POST 36') $(has "$log" 'POST 37')"
sweep
check 'next sweep: the 2 deferred are queued' "ENQUEUE PR_36 $HEAD ENQUEUE PR_37 $HEAD" "$(grep '^ENQUEUE' <<<"$log" | tr '\n' ' ' | sed 's/ $//')"

# --- rerun-verdict: a newest run cancelled over a green one -------------------

# The #6169 pattern (2026-12-24): lint's workflow (102) ran twice at the head in
# the same second. The older run (suite 501, run 9001) passed lint; the newer
# (suite 502, run 9002) was cancelled before any job, so GitHub reads lint as
# expected. Every other required check is green.
CANCEL="$SUITES = {totalCount: 2, nodes: [
    {databaseId: 501, createdAt: \"2026-12-05T06:12:00Z\", status: \"COMPLETED\", conclusion: \"SUCCESS\",
     workflowRun: {databaseId: 9001, event: \"pull_request\", workflow: {databaseId: 102}}},
    {databaseId: 502, createdAt: \"2026-12-05T06:12:00Z\", status: \"COMPLETED\", conclusion: \"CANCELLED\",
     workflowRun: {databaseId: 9002, event: \"pull_request\", workflow: {databaseId: 102}}}]}
  | ($ADDC.nodes[] | select(.name == \"lint\") | .checkSuite.databaseId) = 501"
LINT_IN_502="{__typename: \"CheckRun\", name: \"lint\", status: \"COMPLETED\", conclusion: \"CANCELLED\",
  startedAt: \"2026-12-05T06:11:00Z\", completedAt: \"2026-12-05T06:11:01Z\", isRequired: true,
  checkSuite: {databaseId: 502, createdAt: \"2026-12-05T06:12:00Z\", workflowRun: {event: \"pull_request\", workflow: {databaseId: 102}}}}"
rerun_of() { # jq filter applied to stuck_base() with CANCEL, then the verdict
  stuck_base | jq "$CANCEL" | jq "$1" >"$tmp/rerun.json"
  out=$(bash "$SCRIPT" rerun-verdict "$tmp/rerun.json" 2>&1)
  rc=$?
}

rerun_of '.'
check 'rerun: the newest run, cancelled with no job, hides a green one (same second): re-run it' 'RERUN 9002' "$out"
check '... exit 0' 0 "$rc"
rerun_of "$ADDC.nodes += [$LINT_IN_502] | $ADDC.totalCount += 1"
check 'rerun: the newest run has a cancelled lint job of its own: re-run it' 'RERUN 9002' "$out"
rerun_of "$SUITES.nodes[1].createdAt = \"2026-12-05T06:13:00Z\" | $SUITES.nodes[1].databaseId = 400"
check 'rerun: newer by creation time wins over a lower id' 'RERUN 9002' "$out"
rerun_of "$SUITES.nodes[1].databaseId = 400"
check 'rerun: the cancelled run is the older one: nothing hidden' 'SKIP no-cancelled-run' "$out"
rerun_of "del($ADDC.nodes[] | select(.name == \"lint\")) | $ADDC.nodes += [$LINT_IN_502]"
check 'rerun: no green run of the check anywhere: not this path' 'SKIP no-cancelled-run' "$out"
rerun_of "$SUITES.nodes[1].conclusion = \"FAILURE\" | $ADDC.nodes += [$LINT_IN_502 | .conclusion = \"FAILURE\"] | $ADDC.totalCount += 1"
check 'rerun: the newest run failed for real: never re-run' 'SKIP no-cancelled-run' "$out"
rerun_of "$ADDC.nodes += [$LINT_IN_502 | .conclusion = \"FAILURE\"] | $ADDC.totalCount += 1"
check 'rerun: a cancelled newest run that also holds a real lint failure: never re-run' 'SKIP no-cancelled-run' "$out"
rerun_of "$SUITES.nodes[1] |= (.status = \"IN_PROGRESS\" | .conclusion = null)"
check 'rerun: the newest run still going: not this path' 'SKIP no-cancelled-run' "$out"
rerun_of "$SUITES.nodes[1].workflowRun.event = \"merge_group\""
check 'rerun: a cancelled run for another event: not what GitHub reads here' 'SKIP no-cancelled-run' "$out"
rerun_of "$SUITES.nodes[1].workflowRun.workflow.databaseId = 999"
check 'rerun: a cancelled run of another workflow: not this check' 'SKIP no-cancelled-run' "$out"
rerun_of "($ADDC.nodes[] | select(.name == \"test\") | .conclusion) = \"FAILURE\""
check 'rerun: another required check failing: never re-run' 'SKIP failing-checks' "$out"
rerun_of "($ADDC.nodes[] | select(.name == \"test\")) |= (.status = \"IN_PROGRESS\" | .conclusion = null)"
check 'rerun: another required check still running: a later sweep' 'SKIP checks-pending' "$out"
rerun_of "$SUITES.totalCount = 80"
check 'rerun: more check suites than were read: left alone' 'SKIP checks-unreadable' "$out"
rerun_of '.labels.nodes += [{name: "hold"}]'
check 'rerun: held: left alone' 'SKIP held' "$out"
rerun_of '.autoMergeRequest.enabledAt = "2026-12-07T11:40:00Z"'
check 'rerun: auto-merge on for 20 minutes: left alone' 'SKIP auto-merge-recent' "$out"
rerun_of '.headRefOid = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"'
check 'rerun: the checks read are not for the current head: left alone' 'SKIP head-unknown' "$out"
rerun_of "$SUITES.nodes[1].workflowRun.databaseId = null"
check 'rerun: no run id to re-run: left alone' 'SKIP no-cancelled-run' "$out"
out=$(bash "$SCRIPT" rerun-verdict "$tmp/bad.json" 2>&1)
rc=$?
check 'rerun-verdict, unreadable payload: a skip' 'SKIP unreadable-payload' "$out"
check '... exit 2' 2 "$rc"

# --- sweep: the cancelled-run path --------------------------------------------

# #51 and #54 the #6169 pattern; #52 the same, but its run was re-run already
# (attempt 2); #53 the same, with another required check really failing.
fix=$tmp/fix-rerun
mkdir -p "$fix"
export FIX=$fix
stuck_base | jq "$CANCEL" | jq '.number = 51 | .id = "PR_51"' >"$fix/pr-51.json"
stuck_base | jq "$CANCEL" | jq ".number = 52 | .id = \"PR_52\" | $SUITES.nodes[1].workflowRun.databaseId = 9052" >"$fix/pr-52.json"
stuck_base | jq "$CANCEL" | jq ".number = 53 | .id = \"PR_53\" | $SUITES.nodes[1].workflowRun.databaseId = 9053 | ($ADDC.nodes[] | select(.name == \"test\") | .conclusion) = \"FAILURE\"" >"$fix/pr-53.json"
stuck_base | jq "$CANCEL" | jq ".number = 54 | .id = \"PR_54\" | .autoMergeRequest.enabledAt = \"2026-12-05T06:20:00Z\" | $SUITES.nodes[1].workflowRun.databaseId = 9054" >"$fix/pr-54.json"
echo "1 cancelled $HEAD" >"$fix/run-9002.txt"
echo "2 cancelled $HEAD" >"$fix/run-9052.txt"
echo "1 cancelled $HEAD" >"$fix/run-9054.txt"
echo "1 cancelled $HEAD" >"$fix/run-9053.txt"
relist_all

RERUN_TOKEN=tok-actions sweep --dry-run
check 'rerun dry run: exit 0' 0 "$rc"
check 'rerun dry run: #51 would be re-run, run and head named' yes "$(has "$out" "PR #51 -> RERUN: cancelled run 9002 hides green required checks at head $HEAD (dry run: not re-run)")"
check 'rerun dry run: nothing re-run' no "$(has "$log" 'RERUN ')"
check 'rerun dry run: nothing queued or posted' "no no" "$(has "$log" ENQUEUE) $(has "$log" POST)"
check 'rerun dry run: the run is read with the Actions token' yes "$(has "$log" 'RUNREAD 9002 token=tok-actions')"

GH_TOKEN=app-token sweep
check 'rerun, no RERUN_TOKEN: a warning' yes "$(has "$out" '::warning::queue-reentry: PR #51: a cancelled run hides a green required check, but there is no RERUN_TOKEN; not re-run')"
check '... nothing re-run' no "$(has "$log" 'RERUN ')"
check '... and the stuck-green path decides as before' 1 "$(grep -cx "ENQUEUE PR_51 $HEAD" <<<"$log")"
rm -f "$fix"/comments-*.txt

GH_TOKEN=app-token RERUN_TOKEN=tok-actions sweep
check 'rerun sweep: exit 0' 0 "$rc"
check 'rerun sweep: #51 re-run once, with the Actions token' 1 "$(grep -cx 'RERUN 9002 token=tok-actions' <<<"$log")"
check '... the line before the call' yes "$(has "$out" "PR #51 -> RERUN: cancelled run 9002 hides green required checks at head $HEAD")"
check '... and after it' yes "$(has "$out" "PR #51 -> RERUN: re-ran run 9002 at ${HEAD:0:10}")"
check '... no enqueue try for #51 this sweep' no "$(has "$log" 'ENQUEUE PR_51')"
check '... and no note on #51' no "$(has "$log" 'POST 51')"
check 'rerun sweep: #52 already re-run once: never twice' "no yes" "$(has "$log" 'RERUN 9052') $(has "$out" 'PR #52 -> SKIP already-rerun run=9052')"
check '... the stuck-green path decides for #52 as before' 1 "$(grep -cx "ENQUEUE PR_52 $HEAD" <<<"$log")"
check 'rerun sweep: #53 has a real failure: not even read, not re-run' "no no yes" "$(has "$log" 'RUNREAD 9053') $(has "$log" 'RERUN 9053') $(has "$out" 'PR #53 -> SKIP failing-checks')"
check 'rerun sweep: #54 re-run too' 1 "$(grep -cx 'RERUN 9054 token=tok-actions' <<<"$log")"
check 'rerun sweep: counted' yes "$(has "$out" 'Cancelled required runs re-run: 2')"

# GitHub now reports attempt 2 for both runs.
echo "2 in_progress $HEAD" >"$fix/run-9002.txt"
echo "2 in_progress $HEAD" >"$fix/run-9054.txt"
RERUN_TOKEN=tok-actions sweep
check 'second rerun sweep: once per head, no second re-run' no "$(has "$log" 'RERUN ')"
check '... says why' yes "$(has "$out" 'PR #51 -> SKIP already-rerun run=9002')"

echo "1 cancelled $HEAD" >"$fix/run-9002.txt"
echo "1 cancelled $F" >"$fix/run-9054.txt"
rm -f "$fix"/comments-*.txt
RERUN_TOKEN=tok-actions sweep
check 'the run now belongs to another head: not re-run' "no yes" "$(has "$log" 'RERUN 9054') $(has "$out" 'PR #54 -> SKIP rerun-run-changed run=9054')"
check '... nor queued this sweep' no "$(has "$log" 'ENQUEUE PR_54')"

echo "1 cancelled $HEAD" >"$fix/run-9054.txt"
rm -f "$fix"/comments-*.txt
RERUN_TOKEN=tok-actions FAKE_FAIL=rerun sweep
check 'rerun refused: the fixed warning line' yes "$(has "$out" "::warning title=queue-reentry::cancelled-run rerun failed #51 head=$HEAD run=9002")"
check "... then GitHub's error" yes "$(has "$out" 'PR #51: HTTP 403: Resource not accessible by integration')"
check '... and keeps going with the others' yes "$(has "$log" 'RERUN 9054')"
check '... exit 0' 0 "$rc"
check '... not counted' yes "$(has "$out" 'Cancelled required runs re-run: 0')"

rm -f "$fix"/comments-*.txt
RERUN_TOKEN=tok-actions RERUN_MAX_PER_SWEEP=1 sweep
check 'rerun cap of 1: one re-run' 1 "$(grep -c '^RERUN ' <<<"$log")"
check '... the oldest arming first' yes "$(has "$log" 'RERUN 9002')"
check '... the rest deferred by name' yes "$(has "$out" 'Cancelled-run re-runs: 1 a sweep; deferred: #54')"
check '... and not queued this sweep' no "$(has "$log" 'ENQUEUE PR_54')"

rm "$fix/run-9002.txt" "$fix/run-9054.txt"
rm -f "$fix"/comments-*.txt
RERUN_TOKEN=tok-actions sweep
check 'run unreadable: a warning, nothing re-run' "yes no" "$(has "$out" '::warning::queue-reentry: PR #51: could not read run 9002') $(has "$log" 'RERUN ')"
check '... nor queued' no "$(has "$log" 'ENQUEUE PR_51')"
check '... exit 0' 0 "$rc"

# A dispatch limited to one pull request (ONLY_PR).
echo "1 cancelled $HEAD" >"$fix/run-9002.txt"
echo "1 cancelled $HEAD" >"$fix/run-9054.txt"
RERUN_TOKEN=tok-actions ONLY_PR=54 sweep
check 'ONLY_PR=54: #54 re-run' 1 "$(grep -cx 'RERUN 9054 token=tok-actions' <<<"$log")"
check '... and no other pull request read or touched' "no no no" "$(has "$log" 'STUCK 51') $(has "$log" 'STUCK 52') $(has "$log" 'RERUN 9002')"
check '... says so' yes "$(has "$out" 'Only pull request #54')"
RERUN_TOKEN=tok-actions ONLY_PR='54; x' sweep
check 'ONLY_PR not a number: a warning, nothing swept' "yes no" "$(has "$out" '::warning::queue-reentry: ONLY_PR is not a pull request number; nothing swept') $(has "$log" 'STUCK')"
check '... exit 0' 0 "$rc"

# --- arm-verdict: a Dependabot pull request, auto-merge never turned on -------

# Dependabot opened it from a branch of this repository; its head's first check
# suite is from 10:00; auto-merge was never on and it was never queued.
arm_base() {
  base | jq '.author = {__typename: "Bot", login: "dependabot"} | .isInMergeQueue = false
    | .events = {filteredCount: 0, nodes: []}
    | .commits.nodes[0].commit.checkSuites = {nodes: [{createdAt: "2026-12-22T10:00:00Z"}]}
    | del(.removals, .labelEvents)'
}
arm_of() { # jq filter applied to arm_base(), then the verdict
  arm_base | jq "$1" >"$tmp/arm.json"
  out=$(bash "$SCRIPT" arm-verdict "$tmp/arm.json" 2>&1)
  rc=$?
}
# shellcheck disable=SC2016  # $e is a jq variable
AEV='.events = {filteredCount: 1, nodes: [$e]}'
arm_ev() { # one event, then the verdict
  arm_of "$1 as \$e | $AEV"
}

arm_of '.'
check 'arm: a fresh Dependabot pull request: auto-merge on' ARM "$out"
check '... exit 0' 0 "$rc"
arm_of '.author.login = "dependabot[bot]"'
check 'arm: the REST spelling of the bot counts too' ARM "$out"
arm_of '(.commits.nodes[0].commit.statusCheckRollup.contexts.nodes[] | select(.name == "pr-gates") | .conclusion) = "FAILURE"'
check 'arm: pr-gates red (Security has not signed): armed anyway, pr-gates holds it' ARM "$out"
arm_of '.author = {__typename: "User", login: "dependabot"}'
check 'arm: a user named dependabot is not the bot' 'SKIP not-dependabot' "$out"
arm_of '.author = {__typename: "User", login: "daltonpryce"}'
check 'arm: not Dependabot, auto-merge never on: not this path' 'SKIP not-dependabot' "$out"
arm_of '.author = {__typename: "Bot", login: "renovate"}'
check 'arm: another bot: not this path' 'SKIP not-dependabot' "$out"
arm_of 'del(.author)'
check 'arm: author unreadable: left alone' 'SKIP author-unknown' "$out"
arm_of '.isCrossRepository = true'
check 'arm: from a fork: left alone' 'SKIP from-fork' "$out"
arm_of 'del(.isCrossRepository)'
check 'arm: origin unreadable: left alone' 'SKIP origin-unknown' "$out"
arm_of '.isDraft = true'
check 'arm: a draft: left alone' 'SKIP draft' "$out"
arm_of '.labels.nodes += [{name: "Hold"}]'
check 'arm: held: left alone' 'SKIP held' "$out"
arm_of '.labels = null'
check 'arm: labels unreadable: left alone' 'SKIP labels-unreadable' "$out"
arm_of '.mergeable = "CONFLICTING"'
check 'arm: conflicting: Dependabot rebases it, a later sweep' 'SKIP conflicting' "$out"
arm_of '.mergeable = "UNKNOWN"'
check 'arm: mergeability unknown: a later sweep' 'SKIP mergeability-unknown' "$out"
arm_of '.autoMergeRequest = {enabledAt: "2026-12-22T10:01:00Z"}'
check 'arm: auto-merge already on: nothing to do' 'SKIP auto-merge-on' "$out"
arm_of 'del(.autoMergeRequest)'
check 'arm: auto-merge state missing is not "off"' 'SKIP auto-merge-unknown' "$out"
arm_of '.isInMergeQueue = true'
check 'arm: in the queue: nothing to do' 'SKIP queued' "$out"
arm_of 'del(.isInMergeQueue)'
check 'arm: queue state unreadable: left alone' 'SKIP queue-entry-unknown' "$out"
arm_of '.baseRefName = "release"'
check 'arm: not into main: left alone' 'SKIP base-not-main' "$out"
arm_of '.state = "CLOSED"'
check 'arm: closed: left alone' 'SKIP not-open' "$out"
arm_ev "{__typename: \"AutoMergeDisabledEvent\", createdAt: \"2026-12-22T09:00:00Z\", reason: \"Manually disabled by user\", actor: $ME}"
check 'arm: a person turned auto-merge off, even on an older head: never undone' 'SKIP disarmed-by-hand' "$out"
arm_ev '{__typename: "AutoMergeDisabledEvent", createdAt: "2026-12-22T11:00:00Z", actor: null}'
check 'arm: turned off by an unreadable actor: counts as a person' 'SKIP disarmed-by-hand' "$out"
arm_ev "{__typename: \"AutoMergeDisabledEvent\", createdAt: \"2026-12-22T09:00:00Z\", actor: {login: \"dorkos-merge-tail[bot]\"}}"
check 'arm: turned off only by the sweep app itself: auto-merge on' ARM "$out"
arm_ev "{__typename: \"RemovedFromMergeQueueEvent\", createdAt: \"2026-12-22T11:00:00Z\", reason: \"failed_checks\", actor: $BOT}"
check 'arm: ever in the queue: the ejection path owns it' 'SKIP queued-before' "$out"
arm_ev "{__typename: \"RemovedFromMergeQueueEvent\", createdAt: \"2026-12-22T11:00:00Z\", reason: \"manually removed\", actor: $APP}"
check 'arm: dequeued by queue-repeat-guard (the app): auto-merge stays off' 'SKIP queued-before' "$out"
arm_ev "{__typename: \"AutoMergeEnabledEvent\", createdAt: \"2026-12-22T10:05:00Z\", actor: {login: \"dorkos-merge-tail[bot]\"}}"
check 'arm: the app already armed this head: one try a head' 'SKIP already-armed' "$out"
arm_ev "{__typename: \"AutoMergeEnabledEvent\", createdAt: \"2026-12-22T09:00:00Z\", actor: $APP}"
check 'arm: the app armed an older head: this head gets its try' ARM "$out"
arm_of '.events.filteredCount = 150'
check 'arm: more history than was read: left alone' 'SKIP history-unknown' "$out"
arm_of '.events.totalCount = 17'
check 'arm: totalCount counts every timeline item, not the read types: armed (#6061)' ARM "$out"
arm_of '.events = {nodes: []}'
check 'arm: no filteredCount: left alone' 'SKIP history-unknown' "$out"
arm_of '.events = null'
check 'arm: history unreadable: left alone' 'SKIP history-unknown' "$out"
arm_of '.commits.nodes[0].commit.checkSuites.nodes = []'
check 'arm: no check suite on the head yet: a later sweep' 'SKIP head-unknown' "$out"
arm_of '.headRefOid = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"'
check 'arm: the head read is not the current head: left alone' 'SKIP head-unknown' "$out"
out=$(bash "$SCRIPT" arm-verdict "$tmp/bad.json" 2>&1)
rc=$?
check 'arm-verdict, unreadable payload: a skip' 'SKIP unreadable-payload' "$out"
check '... exit 2' 2 "$rc"

# --- sweep: the Dependabot path -----------------------------------------------

# #40 stuck green (shares the cap); #41 and #49 fresh Dependabot pull requests;
# #42 from a fork, #43 a draft, #44 held, #45 conflicting, #46 disarmed by a
# person, #47 not Dependabot with auto-merge never on, #48 already armed by the
# app at this head.
fix=$tmp/fix-arm
mkdir -p "$fix"
export FIX=$fix
stuck_base | jq '.number = 40 | .id = "PR_40"' >"$fix/pr-40.json"
arm_pr() { # number, extra jq filter
  arm_base | jq --argjson n "$1" '.number = $n | .id = "PR_\($n)"' | jq "$2" >"$fix/pr-$1.json"
}
arm_pr 41 '.'
arm_pr 42 '.isCrossRepository = true'
arm_pr 43 '.isDraft = true'
arm_pr 44 '.labels.nodes += [{name: "do-not-merge"}]'
arm_pr 45 '.mergeable = "CONFLICTING"'
arm_pr 46 ".events = {filteredCount: 2, nodes: [{__typename: \"AutoMergeEnabledEvent\", createdAt: \"2026-12-22T10:05:00Z\", actor: $APP}, {__typename: \"AutoMergeDisabledEvent\", createdAt: \"2026-12-22T10:20:00Z\", actor: $ME}]}"
arm_pr 47 '.author = {__typename: "User", login: "daltonpryce"}'
arm_pr 48 ".events = {filteredCount: 1, nodes: [{__typename: \"AutoMergeEnabledEvent\", createdAt: \"2026-12-22T10:05:00Z\", actor: $APP}]}"
arm_pr 49 '.'
relist_all

sweep --dry-run
check 'arm dry run: exit 0' 0 "$rc"
check 'arm dry run: #41 would be armed' yes "$(has "$out" "PR #41 -> ARM at ${HEAD:0:10} (dry run: auto-merge left off)")"
check 'arm dry run: #49 too' yes "$(has "$out" 'PR #49 -> ARM at')"
check 'arm dry run: nothing armed' no "$(has "$log" ENABLE)"
check 'arm dry run: nothing posted' no "$(has "$log" POST)"

STUCK_MAX_PER_SWEEP=2 sweep --dry-run
check 'arm: the cap is shared with stuck-green (1 enqueue + 1 arm)' 1 "$(grep -c 'ARM at .*dry run' <<<"$out")"
check '... the rest deferred by name' yes "$(has "$out" 'Dependabot: 2 a sweep with stuck-green; deferred: #49')"

sweep
check 'arm sweep: exit 0' 0 "$rc"
check 'arm sweep: #41 auto-merge on, pinned to the head it judged' 1 "$(grep -cx "ENABLE PR_41 $HEAD" <<<"$log")"
check 'arm sweep: #49 auto-merge on' 1 "$(grep -cx "ENABLE PR_49 $HEAD" <<<"$log")"
check 'arm sweep: nothing else armed' 2 "$(grep -c '^ENABLE' <<<"$log")"
for n in 42 43 44 45 46 47; do
  check "arm sweep: #$n ruled out by the list read" no "$(has "$log" "ARMREAD $n")"
done
check 'arm sweep: #48 read, already armed at this head' "yes yes" "$(has "$log" 'ARMREAD 48') $(has "$out" 'PR #48 -> SKIP already-armed')"
check 'arm sweep: no note on a Dependabot pull request' 0 "$(grep -cE '^POST 4[1-9]$' <<<"$log")"
check 'arm sweep: counted' yes "$(has "$out" 'Dependabot armed: 2')"

FAKE_FAIL=enable sweep
check 'arm refused: the fixed warning line' yes "$(has "$out" "::warning title=queue-reentry::dependabot arm failed #41 head=$HEAD")"
check "... then GitHub's error" yes "$(has "$out" 'PR #41: enable refused')"
check '... and keeps going with the others' yes "$(has "$log" 'ENABLE PR_49')"
check '... exit 0' 0 "$rc"
check '... not counted' yes "$(has "$out" 'Dependabot armed: 0')"

echo
echo "queue-reentry fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
