# required-check-state.jq: whether one required check is green on a pull
# request's head, judged the way the merge queue judges it.
#
# Two sweeps act on that answer with a write token, so they share it here and
# cannot disagree: scripts/queue-reentry.sh (turns auto-merge back on after an
# ejection) and scripts/release-window-enqueue.sh (queues an armed pull request
# the queue never took in). Fixtures: scripts/test-queue-reentry.sh and
# scripts/test-release-window-enqueue.sh.
#
# Load it with `jq -L .github/scripts 'include "required-check-state"; ...'`.

include "required-workflow-runs";

# The state of required check $name on one head: pass | pending | fail |
# missing.
#
# Input: the head commit's statusCheckRollup context nodes (CheckRun and
# StatusContext objects). $suites: the same commit's check suites, each
# {createdAt, workflowRun: {event, workflow: {databaseId}}}.
#
# - The newest run of the name counts; a run that has not started yet is
#   newest. SUCCESS, NEUTRAL and SKIPPED pass, as GitHub counts them.
# - A workflow organization ruleset 28474099 can require counts by workflow id
#   only: its ruleset copy when that ran on this head, else its own
#   (required-workflow-runs.jq).
# - A check run whose workflow has a NEWER run on the same head for the same
#   event is not green, whatever it says: GitHub reads the newest run, and when
#   that run is still going or produced no job of this name it reports the
#   check as expected (#4054, 2026-11-20: the newest run was cancelled before
#   any job started, and the older run's green did not count).
def required_state($name; $suites):
  map(select(type == "object"))
  | (if required_workflows[$name] | not then .
     else map(select(.name? == $name)) | counted($name; .checkSuite.workflowRun.workflow.databaseId?) end)
  | [.[]
     | if .__typename == "StatusContext" then
         select(.context == $name)
         | {at: (.createdAt // ""),
            s: ({"SUCCESS": "pass", "PENDING": "pending", "EXPECTED": "pending"}[.state // ""]
                // "fail")}
       else
         select(.name == $name)
         | (.checkSuite.workflowRun.workflow.databaseId? // null) as $wf
         | (.checkSuite.workflowRun.event? // null) as $event
         | (.checkSuite.createdAt? // null) as $made
         | {at: (.startedAt // "9999"),
            s: (if (.status // "") != "COMPLETED" then "pending"
                elif ((.conclusion // "") | IN("SUCCESS", "NEUTRAL", "SKIPPED")) | not then "fail"
                elif $wf != null and $made != null
                     and any($suites[]?; type == "object"
                             and .workflowRun.workflow.databaseId? == $wf
                             and .workflowRun.event? == $event
                             and (.createdAt // "") > $made)
                                                                  then "pending"
                else "pass" end)}
       end]
  | sort_by(.at) | last | (.s // "missing");
