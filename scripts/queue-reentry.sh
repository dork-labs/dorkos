#!/usr/bin/env bash
# Puts a pull request back into the merge queue after the queue itself took it
# out, once it is green and merges cleanly again (DOR-5098).
#
# Why this exists: when the merge queue removes a pull request (a check failed
# in the group build, it conflicted with an entry ahead of it, or `main` was
# red), GitHub turns its auto-merge off and nothing turns it back on. Since PRs
# auto-merge from the moment they open (scripts/open-pr.sh) no agent watches
# for it, so an ejected pull request sat idle: on 2026-11-24, 9 of the 14 queue
# ejections since arming retired waited more than an hour (the ledger entry
# has the numbers). This is the pipeline's job, not an agent's.
#
# .github/workflows/queue-reentry.yml runs `sweep` from main's copy. For each
# open pull request into main whose LAST merge-queue event is a removal by the
# merge queue itself (a person or another workflow taking it out is a
# deliberate act and is never undone), with auto-merge off and not turned on
# or off by anyone since that removal:
#   - held (hold, do-not-merge, wip, blocked)        -> nothing
#   - from a fork                                    -> nothing; a
#     maintainer turns auto-merge back on, as for the first arming
#   - mergeable, every required check green          -> auto-merge back on,
#     which queues it again
#   - conflicting with main                          -> one comment per head
#     asking the author to merge main
#   - a required check failing, pending or missing   -> nothing; a later sweep
#     looks again
#   - its head re-entered by this workflow twice     -> nothing
#   - its head failed the same required check in two queue builds -> nothing:
#     scripts/queue-repeat-guard.sh would take it straight back out
# The rule is about the latest removal, not the head: a pull request the queue
# took out on an old head and whose author has since merged main qualifies as
# soon as the new head is green.
#
# The same sweep also tells the author of any pull request that waits on
# auto-merge but conflicts with main. GitHub has no merge commit to test for
# such a pull request, so no `pull_request` workflow runs: no checks, no
# review, no Security verdict, and nothing says why (#4296 sat over two hours
# like that on 2026-11-24). For each open pull request into main, not a draft,
# with auto-merge on:
#   - held                                           -> nothing
#   - conflicting with main                          -> one comment per head
#     asking the author to merge main
#   - mergeability not computed yet (UNKNOWN)        -> nothing; listing it
#     starts GitHub computing it, so a later sweep knows
#   - anything else                                  -> nothing
# This path only comments; it never turns auto-merge on or off. Both paths
# leave the same per-head marker, so one head never gets two notes. It reads
# nothing beyond the one paginated list query except, per such pull request,
# its comments.
#
# Third, the sweep queues a pull request GitHub left out of the queue (DOR-5633).
# Sometimes GitHub never enqueues a pull request whose auto-merge is on and
# whose required checks are all green, and nothing re-triggers it: #4968 sat 9
# hours on 2026-12-02 (merge state BLOCKED, every required check green), and
# #5237 #5238 #5241 #5242 #5251 #5254 #5258 were green from 2026-12-05 ~06:35Z
# and were queued only when a person turned auto-merge off and on on 12-07.
# For each open pull request into main, auto-merge on and not in the queue:
#   - a draft, from a fork, or held                  -> nothing
#   - auto-merge on for less than STUCK_MINUTES      -> nothing; GitHub may
#     still queue it
#   - not MERGEABLE, or merge state not CLEAN, BLOCKED, HAS_HOOKS or UNSTABLE
#                                                    -> nothing
#   - auto-merge turned off or a queue removal since auto-merge was turned on,
#     by anyone but the merge-tail app (agents act as people; an unreadable
#     actor counts as a person)                      -> nothing
#   - a required check (ci/required-checks.json, plus any check GitHub marks
#     required for this pull request) failing, pending or missing on the head,
#     or green only on an older run of a workflow whose newest run on the head
#     has no result yet (#4054)                      -> nothing; a later sweep
#     looks again. A failing check that is not required does not count.
#   - the last required check finished less than STUCK_SETTLE_MINUTES ago
#                                                    -> nothing; GitHub usually
#     queues it by itself within a minute
#   - this head already has the enqueue note         -> nothing: one try a head
#   - otherwise                                      -> enqueuePullRequest,
#     pinned to the head it judged (never a jump), then one note on the pull
#     request carrying the per-head marker `<!-- queue-reentry enqueue
#     head=<sha> -->`, whether the call worked or not
# Before each try it logs who turned auto-merge on, when, and the head (also to
# the job summary). At most STUCK_MAX_PER_SWEEP tries a sweep, oldest auto-merge
# first; the rest are logged as "deferred: #a #b" for the next sweep. A refused
# call prints exactly this line, for the digest and alarm to grep:
#   ::warning title=queue-reentry::stuck-green enqueue failed #<n> head=<sha>
# followed by GitHub's error on the next line. A refused call on a pull request
# GitHub has queued meanwhile is not a refusal: no warning and no note. It reads one light query per
# pull request the list read cannot rule out, plus its comments before a try.
#
# Inside the stuck-green path, before its enqueue, the sweep re-runs a required
# check's workflow run that was cancelled over a green one. GitHub reads a
# required check from the newest run of its workflow at the head, so when that
# run was cancelled (a concurrency group settling a burst of events out of
# order, before changelog-fragment-check.yml stopped cancelling) the check
# reads "expected" however many older runs passed, and enqueuePullRequest
# refuses: "2 of 16 required status checks are expected" on #6169, 2026-12-24.
# For each pull request the stuck-green path read:
#   - not the stuck-green rule's own pre-check       -> that path's SKIP
#   - some required check whose workflow's newest run on the head (for that
#     run's event) finished CANCELLED with no other result for the check, while
#     an older run of that workflow passed it, and every other required check
#     green                                          -> re-run that newest run
#   - otherwise                                      -> the stuck-green path
#     decides, as before
# It re-runs only an attempt 1 still cancelled at this head (the run's own
# attempt number is the per-head marker: a re-run makes it 2, and an attempt 2
# is never re-run), at most RERUN_MAX_PER_SWEEP a sweep (the rest are logged as
# "deferred: #a #b"), and skips the enqueue for that pull request this sweep:
# GitHub queues it once the re-run is green. The re-run uses RERUN_TOKEN (the
# workflow token, with Actions: write; the merge-tail app has none), and also
# reads the run with it. A refused re-run prints exactly this line, then
# GitHub's error:
#   ::warning title=queue-reentry::cancelled-run rerun failed #<n> head=<sha> run=<id>
#
# Fourth, the sweep turns auto-merge on for a Dependabot pull request at open.
# PRs auto-merge from the moment they open, but scripts/open-pr.sh is what arms
# them, and Dependabot does not use it; since no agent touches an open pull
# request (2026-12-22), #6033 and #6061 sat with auto-merge off. Arming early is
# safe: auto-merge fires only once every required check is green, and pr-gates
# stays red on a Dependabot pull request until Security's signed review is at
# that exact head. For each open pull request into main whose author is the
# `dependabot` bot (GitHub's own app login; a user of that name is not it):
#   - from a fork, a draft or held                   -> nothing
#   - auto-merge on, or in the queue                 -> nothing
#   - ever in the merge queue                        -> nothing; the ejection
#     path above owns it from then on
#   - auto-merge ever turned off by anyone but the merge-tail app (agents act
#     as people; an unreadable actor counts as a person) -> nothing: a
#     deliberate disarm is never undone
#   - auto-merge already turned on at this head by this workflow's app
#                                                    -> nothing: one try a head
#   - conflicting, or mergeability not computed yet  -> nothing; Dependabot
#     rebases its own pull requests, and a later sweep looks again
#   - otherwise                                      -> auto-merge on, pinned
#     to the head it judged, with no wait for checks: pr-gates holds it. This
#     arming comes before any queue removal, so it is not one of the ejection
#     path's two re-entries (those count only the app's armings after one).
#     To keep a Dependabot pull request from being armed, add a hold label.
# It reads one light query per pull request the list read cannot rule out, and
# shares the STUCK_MAX_PER_SWEEP cap with the stuck-green path (what that path
# left of it); the rest are logged as "deferred: #a #b". A refused call leaves
# no event, so the next sweep tries again, and prints exactly this line,
# followed by GitHub's error on the next:
#   ::warning title=queue-reentry::dependabot arm failed #<n> head=<sha>
#
# Anything that cannot be read means "do nothing". `sweep` never fails: every
# problem is a `::warning::`, so nobody has a red run to chase.
#
# Usage:
#   scripts/queue-reentry.sh verdict <pr.json>
#       <pr.json> is the pullRequest object from DETAIL_QUERY below. Prints one
#       line: ENABLE | COMMENT | SKIP <reason>. Exit 2 when it is not JSON.
#   scripts/queue-reentry.sh conflict-verdict <pr.json>
#       <pr.json> is one node of LIST_QUERY below. Prints COMMENT when it waits
#       on auto-merge but conflicts with main, else SKIP <reason>. Exit 2 when
#       it is not JSON.
#   scripts/queue-reentry.sh stuck-verdict <pr.json> [<comments.txt>]
#       <pr.json> is the pullRequest object from STUCK_QUERY below; <comments.txt>
#       the bodies of its comments, when read. Prints ENQUEUE when GitHub left
#       it out of the queue with every required check green, else SKIP
#       <reason>. Exit 2 when it is not JSON.
#   scripts/queue-reentry.sh rerun-verdict <pr.json>
#       <pr.json> is the pullRequest object from STUCK_QUERY below. Prints
#       RERUN <run-id>... when a required check is hidden by a newest run that
#       was cancelled, else SKIP <reason>. Exit 2 when it is not JSON.
#   scripts/queue-reentry.sh arm-verdict <pr.json>
#       <pr.json> is the pullRequest object from ARM_QUERY below. Prints ARM
#       when it is a Dependabot pull request to turn auto-merge on for, else
#       SKIP <reason>. Exit 2 when it is not JSON.
#   scripts/queue-reentry.sh comment <head-sha> [ejected|conflicting|enqueued|enqueue-failed]
#       prints the note left on a conflicting pull request the queue took out
#       (ejected, the default), one that waits on auto-merge (conflicting), or
#       one the sweep queued (enqueued) or tried to (enqueue-failed)
#   scripts/queue-reentry.sh sweep [--dry-run]
#       reads every open pull request, decides and acts (prints, never writes,
#       with --dry-run)
#
# Environment: GH (default gh), REPO (owner/name, required for sweep),
# REQUIRED_CHECKS (default ci/required-checks.json beside this script),
# REQUIRED_WORKFLOW_RUNS_LIB (the directory of required-workflow-runs.jq,
# default .github/scripts beside this script),
# REPEAT_GUARD (default scripts/queue-repeat-guard.sh beside this script),
# REENTRY_ACTOR (the GitHub App login whose auto-merge turns count as
# re-entries; default dorkos-merge-tail), REENTRY_RETRY_DELAY (seconds between
# reads while GitHub is still computing mergeability; default 5),
# STUCK_MINUTES (default 30), STUCK_SETTLE_MINUTES (default 10),
# STUCK_MAX_PER_SWEEP (default 5; enqueue and Dependabot tries together),
# RERUN_MAX_PER_SWEEP (default 3): whole numbers, else the default and a
# warning; QUEUE_REENTRY_NOW (epoch seconds, for fixtures; default the clock);
# RERUN_TOKEN (the token for the run read and the re-run; without it a sweep
# re-runs nothing, and a dry run reads with GH's own login); ONLY_PR (a pull
# request number: every path sees only that one; anything else sweeps nothing).
#
# Fixtures: scripts/test-queue-reentry.sh.

# shellcheck disable=SC2016  # the single-quoted $s are jq and GraphQL variables
set -uo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
GH=${GH:-gh}
required_file=${REQUIRED_CHECKS:-$here/../ci/required-checks.json}
rw_lib=${REQUIRED_WORKFLOW_RUNS_LIB:-$here/../.github/scripts}
repeat_guard=${REPEAT_GUARD:-$here/queue-repeat-guard.sh}
actor=${REENTRY_ACTOR:-dorkos-merge-tail}
actor=${actor%\[bot\]}

# How many times this workflow may put one head back. The repeat guard stops a
# head that keeps failing the SAME check; this stops one that keeps being
# ejected for different reasons.
MAX_REENTRIES=2
MARKER_PREFIX='<!-- queue-reentry head='
# Its own marker, so a head the sweep queued can still get the merge-main note
# if it later conflicts.
ENQUEUE_MARKER_PREFIX='<!-- queue-reentry enqueue head='

# Whole-number settings; anything else falls back to the default, and the
# sweep says so.
bad_env=
int_env() { # name, default
  local v=${!1:-$2}
  if [[ "$v" =~ ^[0-9]+$ ]]; then echo "$((10#$v))"; else echo "$2"; fi
}
for _v in STUCK_MINUTES STUCK_SETTLE_MINUTES STUCK_MAX_PER_SWEEP RERUN_MAX_PER_SWEEP QUEUE_REENTRY_NOW; do
  [[ -z "${!_v:-}" || "${!_v}" =~ ^[0-9]+$ ]] || bad_env+=" $_v"
done
stuck_minutes=$(int_env STUCK_MINUTES 30)
settle_minutes=$(int_env STUCK_SETTLE_MINUTES 10)
max_enqueues=$(int_env STUCK_MAX_PER_SWEEP 5)
max_reruns=$(int_env RERUN_MAX_PER_SWEEP 3)
now=$(int_env QUEUE_REENTRY_NOW "$(date +%s)")

usage() {
  echo "usage: $0 verdict <pr.json> | conflict-verdict <pr.json> | stuck-verdict <pr.json> [<comments.txt>] | rerun-verdict <pr.json> | arm-verdict <pr.json> | comment <head-sha> [ejected|conflicting|enqueued|enqueue-failed] | sweep [--dry-run]" >&2
  exit 2
}

# The events that say who last moved this pull request in or out of the queue.
EVENT_TYPES='ADDED_TO_MERGE_QUEUE_EVENT,REMOVED_FROM_MERGE_QUEUE_EVENT,AUTO_MERGE_ENABLED_EVENT,AUTO_MERGE_DISABLED_EVENT'
EVENT_FIELDS='nodes{ __typename
  ... on AddedToMergeQueueEvent{ createdAt actor{ login } }
  ... on RemovedFromMergeQueueEvent{ createdAt reason actor{ login } }
  ... on AutoMergeEnabledEvent{ createdAt actor{ login } }
  ... on AutoMergeDisabledEvent{ createdAt reason actor{ login } } }'

LIST_QUERY='query($owner:String!,$name:String!,$endCursor:String){
  repository(owner:$owner,name:$name){
    pullRequests(states:OPEN, first:50, after:$endCursor){
      pageInfo{ hasNextPage endCursor }
      nodes{ number state isDraft isCrossRepository baseRefName mergeable mergeStateStatus headRefOid
        isInMergeQueue autoMergeRequest{ enabledAt } mergeQueueEntry{ state }
        author{ __typename login }
        labels(first:100){ nodes{ name } }
        events: timelineItems(last:30, itemTypes:['"$EVENT_TYPES"']){ '"$EVENT_FIELDS"' } } } } }'

# `removals` is the shape scripts/should-arm-automerge-input.sh reads, so the
# repeat rule sees the same failed checks queue-repeat-guard.yml sees.
DETAIL_QUERY='query($owner:String!,$name:String!,$number:Int!){
  repository(owner:$owner,name:$name){
    pullRequest(number:$number){
      id number state isDraft isCrossRepository baseRefName mergeable headRefOid
      autoMergeRequest{ enabledAt } mergeQueueEntry{ state }
      labels(first:100){ nodes{ name } }
      labelEvents: timelineItems(last:50, itemTypes:[LABELED_EVENT]){ nodes{
        ... on LabeledEvent{ createdAt label{ name } } } }
      events: timelineItems(last:100, itemTypes:['"$EVENT_TYPES"']){ '"$EVENT_FIELDS"' }
      removals: timelineItems(last:50, itemTypes:[REMOVED_FROM_MERGE_QUEUE_EVENT]){ nodes{
        ... on RemovedFromMergeQueueEvent{ createdAt reason
          beforeCommit{ checkSuites(first:50){ nodes{
            checkRuns(first:50, filterBy:{conclusions:[FAILURE,TIMED_OUT,STARTUP_FAILURE]}){
              nodes{ name } } } } } } } }
      commits(last:1){ nodes{ commit{ oid
        checkSuites(first:50){ nodes{ createdAt workflowRun{ event workflow{ databaseId } } } }
        statusCheckRollup{ contexts(first:100){ totalCount nodes{ __typename
          ... on CheckRun{ name status conclusion startedAt
            checkSuite{ createdAt workflowRun{ event workflow{ databaseId } } } }
          ... on StatusContext{ context state createdAt } } } } } } } } } }'

# What the stuck-green path reads for one pull request the list could not rule
# out: the list's fields, who armed it, and the head's checks with GitHub's own
# view of which are required. No removal history, so it stays cheap.
STUCK_QUERY='query($owner:String!,$name:String!,$number:Int!){
  repository(owner:$owner,name:$name){
    pullRequest(number:$number){
      id number state isDraft isCrossRepository baseRefName mergeable mergeStateStatus headRefOid
      isInMergeQueue autoMergeRequest{ enabledAt enabledBy{ login } } mergeQueueEntry{ state }
      labels(first:100){ nodes{ name } }
      events: timelineItems(last:100, itemTypes:['"$EVENT_TYPES"']){ '"$EVENT_FIELDS"' }
      commits(last:1){ nodes{ commit{ oid
        checkSuites(last:100){ totalCount nodes{ databaseId createdAt status conclusion
          workflowRun{ databaseId event workflow{ databaseId } } } }
        statusCheckRollup{ contexts(first:100){ totalCount nodes{ __typename
          ... on CheckRun{ name status conclusion startedAt completedAt isRequired(pullRequestNumber:$number)
            checkSuite{ databaseId createdAt workflowRun{ event workflow{ databaseId } } } }
          ... on StatusContext{ context state createdAt isRequired(pullRequestNumber:$number) } } } } } } } } } }'

# What the Dependabot path reads for one pull request the list could not rule
# out: the list's fields, the whole auto-merge and queue history (filteredCount
# says whether it is whole: totalCount counts every timeline item, whatever
# itemTypes asks for, so a Dependabot pull request with no queue or auto-merge
# event read as unknown and was never armed, #6033 and #6061 on 2026-12-23),
# and when the head was pushed. No checks: arming
# does not wait for them.
ARM_QUERY='query($owner:String!,$name:String!,$number:Int!){
  repository(owner:$owner,name:$name){
    pullRequest(number:$number){
      id number state isDraft isCrossRepository baseRefName mergeable headRefOid
      isInMergeQueue autoMergeRequest{ enabledAt } mergeQueueEntry{ state }
      author{ __typename login }
      labels(first:100){ nodes{ name } }
      events: timelineItems(last:100, itemTypes:['"$EVENT_TYPES"']){ filteredCount '"$EVENT_FIELDS"' }
      commits(last:1){ nodes{ commit{ oid checkSuites(first:50){ nodes{ createdAt } } } } } } } }'

# The part of the rule the cheap list read can already answer, shared with the
# verdict so the two cannot disagree: open, into main, not a draft, from a
# branch of this repository (not a fork), auto-merge
# off, not queued, and the latest merge-queue event a removal by the queue
# itself with no auto-merge change after it. Prints "eligible" or why not.
ELIGIBLE_DEF='
  def bare: sub("\\[bot\\]$"; "");
  def events: (.events.nodes // null);
  def last_queue_index:
    [events | to_entries[]
     | select(.value.__typename == "AddedToMergeQueueEvent"
              or .value.__typename == "RemovedFromMergeQueueEvent") | .key] | max;
  def precheck:
    if (.state // "") != "OPEN"                       then "not-open"
    elif (.isDraft | type) != "boolean"               then "draft-unknown"
    elif .isDraft                                     then "draft"
    elif (.baseRefName // "") != "main"               then "base-not-main"
    # Only a branch of this repository goes back in by itself. A pull request
    # from a fork is re-armed by a maintainer, as it was armed the first time.
    elif (.isCrossRepository | type) != "boolean"     then "origin-unknown"
    elif .isCrossRepository                           then "from-fork"
    elif (has("autoMergeRequest") | not)              then "auto-merge-unknown"
    elif .autoMergeRequest != null                    then "auto-merge-on"
    elif (has("mergeQueueEntry") | not)               then "queue-entry-unknown"
    elif .mergeQueueEntry != null                     then "queued"
    elif (events | type) != "array"                   then "history-unknown"
    elif last_queue_index == null                     then "never-queued"
    else last_queue_index as $i | events[$i] as $e
      | if $e.__typename != "RemovedFromMergeQueueEvent" then "not-removed"
        elif ($e.reason // "" | ascii_downcase) == "merged" then "not-removed"
        # Only the queue ejecting it counts. A person, an agent or another
        # workflow (queue-repeat-guard dequeues as the merge-tail app) took it
        # out on purpose.
        elif (($e.actor.login // "") | bare) != "github-merge-queue"
                                                      then "removed-by-hand"
        # Someone turned auto-merge on or off since: theirs to decide.
        elif any(events[$i + 1:][]; .__typename == "AutoMergeEnabledEvent"
                                    or .__typename == "AutoMergeDisabledEvent")
                                                      then "auto-merge-changed-since"
        else "eligible" end
    end;
'

HOLD_LABELS='["hold","do-not-merge","do not merge","wip","blocked"]'

# Whether a pull request carries a hold label, any case. Both paths use it.
HELD_DEF='
  def held($hold):
    [.labels.nodes[] | (.name // "") | ascii_downcase] as $l
    | any($hold[]; . as $h | $l | index($h));
'

# How a required check stands on the head, shared by the ejection and the
# stuck-green paths so they cannot disagree. Needs `include
# "required-workflow-runs";` before it.
CHECKS_DEF='
  def head: (.commits.nodes[0].commit? // null);
  # Per required name, the newest run (a run not started yet is newest). A
  # workflow organization ruleset 28474099 can require counts by workflow id
  # only: its ruleset copy when that ran on this head, else its own. A green
  # check run whose workflow has a NEWER check suite on the same head for the
  # same event is not green: GitHub reads the newest run, and when that is
  # still going or ran no job of this name it reports the check expected
  # (#4054, 2026-11-20). Gives {at, s: pass|pending|fail, done: when it
  # finished}, or null when none.
  def run_of($pr; $name):
    [$pr | head.checkSuites.nodes[]? | select(type == "object")] as $suites
    | [$pr | head.statusCheckRollup.contexts.nodes[]? | select(type == "object")]
    | (if required_workflows[$name] | not then .
       else map(select(.name? == $name)) | counted($name; .checkSuite.workflowRun.workflow.databaseId?) end)
    | [.[]
     | if .__typename == "StatusContext" then
         select(.context == $name)
         | {at: (.createdAt // ""), done: .createdAt,
            s: ({"SUCCESS": "pass", "PENDING": "pending", "EXPECTED": "pending"}[.state // ""]
                // "fail")}
       else
         select(.name == $name)
         | (.checkSuite.workflowRun.workflow.databaseId? // null) as $wf
         | (.checkSuite.workflowRun.event? // null) as $event
         | (.checkSuite.createdAt? // null) as $made
         | {at: (.startedAt // "9999"), done: .completedAt,
            s: (if (.status // "") != "COMPLETED" then "pending"
                elif ((.conclusion // "") | IN("SUCCESS", "NEUTRAL", "SKIPPED")) | not then "fail"
                elif $wf != null and $made != null
                     and any($suites[]; .workflowRun.workflow.databaseId? == $wf
                                        and .workflowRun.event? == $event
                                        and (.createdAt // "") > $made)
                                                      then "pending"
                else "pass" end)}
       end]
    | sort_by(.at) | last;
  def state_of($pr; $name): (run_of($pr; $name).s // "missing");
  def checks_readable:
    (head.statusCheckRollup.contexts | type) == "object"
    and ((head.statusCheckRollup.contexts.nodes | type) == "array")
    and (head.statusCheckRollup.contexts.totalCount
         <= (head.statusCheckRollup.contexts.nodes | length))
    # When the read says how many check suites there are, it read them all.
    and ((head.checkSuites.totalCount // 0) <= ([head.checkSuites.nodes[]?] | length));
'

# The stuck-green rule the list read can already answer, shared by the sweep's
# list filter and stuck-verdict. Prints "eligible" or why not.
STUCK_DEF=$HELD_DEF'
  def bare: sub("\\[bot\\]$"; "");
  def stuck_pre($hold; $now; $stuck; $app):
    if (.state // "") != "OPEN"                       then "not-open"
    elif (.isDraft | type) != "boolean"               then "draft-unknown"
    elif .isDraft                                     then "draft"
    elif (.baseRefName // "") != "main"               then "base-not-main"
    elif (.isCrossRepository | type) != "boolean"     then "origin-unknown"
    elif .isCrossRepository                           then "from-fork"
    elif (has("autoMergeRequest") | not)              then "auto-merge-unknown"
    elif .autoMergeRequest == null                    then "auto-merge-off"
    elif (has("mergeQueueEntry") | not)
         or ((.isInMergeQueue | type) != "boolean")   then "queue-entry-unknown"
    elif .mergeQueueEntry != null or .isInMergeQueue  then "queued"
    elif (.labels.nodes | type) != "array"            then "labels-unreadable"
    elif held($hold)                                  then "held"
    elif .mergeable == "CONFLICTING"                  then "conflicting"
    elif .mergeable != "MERGEABLE"                    then "mergeability-unknown"
    elif ((.mergeStateStatus // "")
          | IN("CLEAN", "BLOCKED", "HAS_HOOKS", "UNSTABLE") | not)
         then "merge-state-\(.mergeStateStatus // "unknown" | ascii_downcase)"
    elif ((.headRefOid // "") | test("^[0-9a-f]{40}$") | not)
                                                      then "head-unknown"
    else (try (.autoMergeRequest.enabledAt | fromdateiso8601) catch null) as $t
      | if $t == null                                 then "auto-merge-time-unknown"
        elif ($now - $t) < ($stuck * 60)              then "auto-merge-recent"
        elif (.events.nodes | type) != "array"        then "history-unknown"
        # Turned off or taken out of the queue since it was armed, by anyone
        # but the merge-tail app: theirs to decide. No actor reads as a person.
        elif (.autoMergeRequest.enabledAt as $en
              | any(.events.nodes[];
                    (.__typename == "AutoMergeDisabledEvent"
                     or .__typename == "RemovedFromMergeQueueEvent")
                    and ((.createdAt // "9999") >= $en)
                    and (((.actor.login // "") | bare) != $app)))
                                                      then "changed-by-hand-since"
        else "eligible" end
    end;
'

# The Dependabot rule the list read can already answer, shared by the sweep's
# list filter and arm-verdict. Prints "eligible" or why not.
ARM_DEF=$HELD_DEF'
  def bare: sub("\\[bot\\]$"; "");
  def arm_pre($hold; $app):
    if (.state // "") != "OPEN"                       then "not-open"
    elif (.author | type) != "object"                 then "author-unknown"
    # GitHub reports its own app as a Bot named dependabot; a user who picked
    # that name is a User, so it does not count.
    elif .author.__typename != "Bot"
         or ((.author.login // "") | bare) != "dependabot" then "not-dependabot"
    elif (.isDraft | type) != "boolean"               then "draft-unknown"
    elif .isDraft                                     then "draft"
    elif (.baseRefName // "") != "main"               then "base-not-main"
    elif (.isCrossRepository | type) != "boolean"     then "origin-unknown"
    elif .isCrossRepository                           then "from-fork"
    elif (has("autoMergeRequest") | not)              then "auto-merge-unknown"
    elif .autoMergeRequest != null                    then "auto-merge-on"
    elif (has("mergeQueueEntry") | not)
         or ((.isInMergeQueue | type) != "boolean")   then "queue-entry-unknown"
    elif .mergeQueueEntry != null or .isInMergeQueue  then "queued"
    elif (.labels.nodes | type) != "array"            then "labels-unreadable"
    elif held($hold)                                  then "held"
    elif .mergeable == "CONFLICTING"                  then "conflicting"
    elif .mergeable != "MERGEABLE"                    then "mergeability-unknown"
    elif ((.headRefOid // "") | test("^[0-9a-f]{40}$") | not)
                                                      then "head-unknown"
    elif (.events.nodes | type) != "array"            then "history-unknown"
    # Once queued, the ejection path decides; this path never fights it or
    # queue-repeat-guard.
    elif any(.events.nodes[]; .__typename == "AddedToMergeQueueEvent"
                              or .__typename == "RemovedFromMergeQueueEvent")
                                                      then "queued-before"
    # Turned off by anyone but the merge-tail app, ever: theirs to decide. No
    # actor reads as a person.
    elif any(.events.nodes[]; .__typename == "AutoMergeDisabledEvent"
                              and (((.actor.login // "") | bare) != $app))
                                                      then "disarmed-by-hand"
    else "eligible" end;
'

# and no review. Read from one LIST_QUERY node; prints "conflicting" or why not.
CONFLICT_DEF=$HELD_DEF'
  def conflict_check($hold):
    if (.state // "") != "OPEN"                       then "not-open"
    elif (.isDraft | type) != "boolean"               then "draft-unknown"
    elif .isDraft                                     then "draft"
    elif (.baseRefName // "") != "main"               then "base-not-main"
    elif (has("autoMergeRequest") | not)              then "auto-merge-unknown"
    elif .autoMergeRequest == null                    then "auto-merge-off"
    elif (.labels.nodes | type) != "array"            then "labels-unreadable"
    elif held($hold)                                  then "held"
    elif .mergeable == "MERGEABLE"                    then "merges-cleanly"
    elif .mergeable != "CONFLICTING"                  then "mergeability-unknown"
    elif ((.headRefOid // "") | test("^[0-9a-f]{40}$") | not)
                                                      then "head-unknown"
    else "conflicting" end;
'

# conflict-verdict <pr.json>: prints COMMENT | SKIP <reason>.
conflict_verdict() {
  local src=$1 v
  if ! jq -e 'type == "object"' "$src" >/dev/null 2>&1; then
    echo "SKIP unreadable-payload"
    return 2
  fi
  v=$(jq -r --argjson hold "$HOLD_LABELS" "$CONFLICT_DEF"' conflict_check($hold)' "$src" 2>/dev/null) || v=
  case "$v" in
    conflicting) echo "COMMENT" ;;
    "") echo "SKIP unreadable-payload" ;;
    *) echo "SKIP $v" ;;
  esac
}

# Sets `required` to the required check names, or prints the SKIP and fails.
load_required() {
  required=$(jq -c '[.contexts[]? | strings]' "$required_file" 2>/dev/null) || required=
  if [[ -z "$required" || "$required" == "[]" ]]; then
    echo "SKIP required-checks-unknown"
    return 1
  fi
  # The module must load and name every id as a positive integer.
  if ! jq -en -L "$rw_lib" 'include "required-workflow-runs"; required_workflows
      | type == "object" and length > 0 and all(.[]; type == "object"
        and ([.repo, .ruleset] | all(type == "number" and . > 0 and . == floor)))' >/dev/null 2>&1; then
    echo "SKIP required-workflows-unknown"
    return 1
  fi
}

# stuck-verdict <pr.json> [<comments.txt>]: prints ENQUEUE | SKIP <reason>.
stuck_verdict() {
  local src=$1 comments=${2:-} pre required v head
  if ! jq -e 'type == "object"' "$src" >/dev/null 2>&1; then
    echo "SKIP unreadable-payload"
    return 2
  fi
  pre=$(jq -r --argjson hold "$HOLD_LABELS" --argjson now "$now" --argjson stuck "$stuck_minutes" \
          --arg app "$actor" "$STUCK_DEF"' stuck_pre($hold; $now; $stuck; $app)' "$src" 2>/dev/null) || pre=
  if [[ "$pre" != eligible ]]; then
    echo "SKIP ${pre:-unreadable-payload}"
    return 0
  fi
  load_required || return 0

  # Every required check green on the head: the names in ci/required-checks.json
  # and any check GitHub marks required here, each read as the ejection path
  # reads it. Then the last of them finished long enough ago that GitHub has
  # had its chance to queue it.
  v=$(jq -r -L "$rw_lib" --argjson req "$required" --argjson now "$now" \
         --argjson settle "$settle_minutes" 'include "required-workflow-runs";'"$CHECKS_DEF"'
    . as $pr
    | if head == null or head.oid != .headRefOid           then "SKIP head-unknown"
      elif checks_readable | not                           then "SKIP checks-unreadable"
      else
        ($req + [head.statusCheckRollup.contexts.nodes[]
                 | select(type == "object" and .isRequired == true)
                 | (.name // .context) | strings] | unique) as $names
        | [$names[] | state_of($pr; .)] as $states
        | if any($states[]; . == "fail")                   then "SKIP failing-checks"
          elif any($states[]; . == "pending")              then "SKIP checks-pending"
          elif any($states[]; . != "pass")                 then "SKIP checks-missing"
          else [$names[] | run_of($pr; .).done] as $done
            | if any($done[]; type != "string")            then "SKIP checks-time-unknown"
              else (try ($done | map(fromdateiso8601) | max) catch null) as $last
                | if $last == null                         then "SKIP checks-time-unknown"
                  elif ($now - $last) < ($settle * 60)     then "SKIP checks-just-green"
                  else "ENQUEUE" end
              end
          end
      end' "$src" 2>/dev/null) || v=
  if [[ -z "$v" ]]; then
    echo "SKIP unreadable-payload"
    return 0
  fi
  if [[ "$v" == ENQUEUE && -n "$comments" ]]; then
    head=$(jq -r '.headRefOid' "$src")
    if [[ ! -r "$comments" ]]; then
      echo "SKIP comments-unreadable"
      return 0
    fi
    if grep -qF -- "${ENQUEUE_MARKER_PREFIX}${head} -->" "$comments"; then
      echo "SKIP already-nudged"
      return 0
    fi
  fi
  echo "$v"
}

# rerun-verdict <pr.json>: prints RERUN <run-id>... | SKIP <reason>.
rerun_verdict() {
  local src=$1 pre required v
  if ! jq -e 'type == "object"' "$src" >/dev/null 2>&1; then
    echo "SKIP unreadable-payload"
    return 2
  fi
  pre=$(jq -r --argjson hold "$HOLD_LABELS" --argjson now "$now" --argjson stuck "$stuck_minutes" \
          --arg app "$actor" "$STUCK_DEF"' stuck_pre($hold; $now; $stuck; $app)' "$src" 2>/dev/null) || pre=
  if [[ "$pre" != eligible ]]; then
    echo "SKIP ${pre:-unreadable-payload}"
    return 0
  fi
  load_required || return 0

  # Per required name: the workflow run ids of the newest runs (per workflow
  # and event, ordered by creation then id, since two runs created in the same
  # second are common) that finished CANCELLED with no other result for this
  # name, while an older run of the same workflow and event passed it. Null
  # when there is none. Every other required name must read green as the
  # stuck-green path reads it.
  v=$(jq -r -L "$rw_lib" --argjson req "$required" 'include "required-workflow-runs";'"$CHECKS_DEF"'
    def green: (.status // "") == "COMPLETED"
               and ((.conclusion // "") | IN("SUCCESS", "NEUTRAL", "SKIPPED"));
    def hidden_by_cancel($pr; $name):
      [$pr | head.statusCheckRollup.contexts.nodes[]?
       | select(type == "object" and .__typename == "CheckRun" and .name == $name)] as $runs
      | [$pr | head.checkSuites.nodes[]? | select(type == "object")] as $suites
      | [$runs[] | select(green) | .checkSuite
         | {wf: .workflowRun.workflow.databaseId?, ev: .workflowRun.event?, id: .databaseId?}
         | select(.wf != null and .ev != null and .id != null)] as $greens
      | [$greens[] | . as $g
         | [$suites[] | select(.workflowRun.workflow.databaseId? == $g.wf
                               and .workflowRun.event? == $g.ev)]
         | sort_by([(.createdAt // ""), (.databaseId // 0)]) | last
         | select(. != null and .databaseId != null and .databaseId != $g.id
                  and .status == "COMPLETED" and .conclusion == "CANCELLED")
         | . as $s
         | select(all($runs[]; (.checkSuite.databaseId? != $s.databaseId)
                               or ((.conclusion // "") == "CANCELLED")))
         | .workflowRun.databaseId? | numbers]
      | unique | if length > 0 then . else null end;
    . as $pr
    | if head == null or head.oid != .headRefOid           then "SKIP head-unknown"
      elif checks_readable | not                           then "SKIP checks-unreadable"
      else
        ($req + [head.statusCheckRollup.contexts.nodes[]
                 | select(type == "object" and .isRequired == true)
                 | (.name // .context) | strings] | unique) as $names
        | [$names[] | {n: ., c: hidden_by_cancel($pr; .)}] as $per
        | [$per[] | select(.c == null) | .n | state_of($pr; .)] as $rest
        | if all($per[]; .c == null)                       then "SKIP no-cancelled-run"
          elif any($rest[]; . == "fail")                   then "SKIP failing-checks"
          elif any($rest[]; . == "pending")                then "SKIP checks-pending"
          elif any($rest[]; . != "pass")                   then "SKIP checks-missing"
          else "RERUN " + ([$per[].c // empty | .[]] | unique | map(tostring) | join(" ")) end
      end' "$src" 2>/dev/null) || v=
  echo "${v:-SKIP unreadable-payload}"
}

# arm-verdict <pr.json>: prints ARM | SKIP <reason>.
arm_verdict() {
  local src=$1 v
  if ! jq -e 'type == "object"' "$src" >/dev/null 2>&1; then
    echo "SKIP unreadable-payload"
    return 2
  fi
  # The list's rule, then a whole history, then one try a head: an arming by
  # the merge-tail app since the head's first check suite (as the ejection
  # path counts its re-entries) means this head had its try.
  v=$(jq -r --argjson hold "$HOLD_LABELS" --arg app "$actor" "$ARM_DEF"'
    def head: (.commits.nodes[0].commit? // null);
    def since: ([head.checkSuites.nodes[]?.createdAt | strings] | min);
    arm_pre($hold; $app) as $pre
    | if $pre != "eligible"                                 then "SKIP \($pre)"
      elif (.events.filteredCount | type) != "number"
           or .events.filteredCount > (.events.nodes | length) then "SKIP history-unknown"
      elif head == null or head.oid != .headRefOid          then "SKIP head-unknown"
      elif since == null                                    then "SKIP head-unknown"
      elif (since as $s
            | any(.events.nodes[]; .__typename == "AutoMergeEnabledEvent"
                                   and (((.actor.login // "") | bare) == $app)
                                   and ((.createdAt // "") > $s)))
                                                            then "SKIP already-armed"
      else "ARM" end' "$src" 2>/dev/null) || v=
  echo "${v:-SKIP unreadable-payload}"
}

# verdict <pr.json>: prints ENABLE | COMMENT | SKIP <reason>.
verdict() {
  local src=$1 pre required guard_in guard_out

  if ! jq -e 'type == "object"' "$src" >/dev/null 2>&1; then
    echo "SKIP unreadable-payload"
    return 2
  fi
  pre=$(jq -r "$ELIGIBLE_DEF"' precheck' "$src" 2>/dev/null) || pre=
  if [[ "$pre" != eligible ]]; then
    echo "SKIP ${pre:-unreadable-payload}"
    return 0
  fi

  load_required || return 0

  local v
  v=$(jq -r -L "$rw_lib" --argjson hold "$HOLD_LABELS" --argjson req "$required" \
         --arg actor "$actor" --argjson max "$MAX_REENTRIES" 'include "required-workflow-runs";'"$HELD_DEF"'
'"$CHECKS_DEF"'
    def bare: sub("\\[bot\\]$"; "");
    def since: ([head.checkSuites.nodes[]?.createdAt | strings] | min);

    if (.labels.nodes | type) != "array"                    then "SKIP labels-unreadable"
    elif held($hold)                                        then "SKIP held"
    elif .mergeable == "CONFLICTING"                        then "COMMENT"
    elif .mergeable != "MERGEABLE"                          then "SKIP mergeability-unknown"
    elif head == null or head.oid != .headRefOid            then "SKIP head-unknown"
    elif since == null                                      then "SKIP head-unknown"
    # A re-entry is the app turning auto-merge on after a queue removal; its
    # arming of a Dependabot pull request at open, before any removal, is not.
    elif (since as $s
          | ([.events.nodes | to_entries[]
              | select(.value.__typename == "RemovedFromMergeQueueEvent") | .key] | min) as $first
          | [.events.nodes | to_entries[]
             | select($first != null and .key > $first)
             | .value | select(.__typename == "AutoMergeEnabledEvent")
             | select(((.actor.login // "") | bare) == $actor)
             | select((.createdAt // "") > $s)] | length) >= $max
                                                            then "SKIP reentered-twice"
    elif (head.statusCheckRollup.contexts | type) != "object"
         or ((head.statusCheckRollup.contexts.nodes | type) != "array")
         or (head.statusCheckRollup.contexts.totalCount
             > (head.statusCheckRollup.contexts.nodes | length))
                                                            then "SKIP checks-unreadable"
    elif (. as $pr | any($req[]; state_of($pr; .) == "fail"))
                                                            then "SKIP failing-checks"
    elif (. as $pr | any($req[]; state_of($pr; .) != "pass"))
                                                            then "SKIP checks-pending"
    else "CHECK-REPEATS" end' "$src" 2>/dev/null) || v=
  if [[ -z "$v" ]]; then
    echo "SKIP unreadable-payload"
    return 0
  fi
  if [[ "$v" != CHECK-REPEATS ]]; then
    echo "$v"
    return 0
  fi

  # Last, the repeat rule, asked of queue-repeat-guard.sh itself so the two
  # cannot disagree: a head it would take straight back out is not put back.
  guard_in=$(mktemp)
  jq '{number, headRefOid,
       labels: [.labels.nodes[]?],
       headSince: ([.commits.nodes[0].commit.checkSuites.nodes[]?.createdAt | strings] | min),
       queueRemovals: (if (.removals.nodes | type) == "array"
                       then [.removals.nodes[]
                             | {at: .createdAt, reason,
                                failedChecks: ([.beforeCommit.checkSuites.nodes[]?
                                                .checkRuns.nodes[]?.name] | unique)}]
                       else null end),
       requeueOkAt: ([.labelEvents.nodes[]?
                      | select((.label.name // "" | ascii_downcase) == "requeue-ok")
                      | .createdAt] | max)}' "$src" >"$guard_in" 2>/dev/null
  guard_out=$(REQUIRED_CHECKS="$required_file" bash "$repeat_guard" verdict "$guard_in" 2>/dev/null | head -n 1)
  rm -f "$guard_in"
  case "$guard_out" in
    DEQUEUE) echo "SKIP repeat-queue-failure" ;;
    "KEEP no-repeat" | "KEEP requeue-ok") echo "ENABLE" ;;
    *) echo "SKIP queue-history-unknown" ;;
  esac
}

comment() {
  local head=$1 kind=${2:-ejected}
  if [[ "$kind" == enqueued || "$kind" == enqueue-failed ]]; then
    if [[ "$kind" == enqueued ]]; then
      echo "**GitHub had not put this pull request in the merge queue, though auto-merge was on and every required check was green, so the queue-reentry sweep put it in.**"
      echo
      echo "Nothing to do. It was queued at head \`${head:0:10}\`; a new push takes it out as usual."
    else
      echo "**This pull request has auto-merge on and every required check green, but GitHub has not put it in the merge queue, and the queue-reentry sweep could not either.**"
      echo
      echo "Turn auto-merge off and on again (\`gh pr merge --disable-auto <n>\`, then \`gh pr merge --auto <n>\`) to queue it. The sweep tries once per head."
    fi
    echo
    echo "${ENQUEUE_MARKER_PREFIX}${head} -->"
    return 0
  fi
  if [[ "$kind" == conflicting ]]; then
    echo "**This pull request no longer merges with \`main\`, so GitHub runs no checks or review on it.**"
    echo
    echo "Merge \`main\` into the branch (a normal merge, not a rebase) and push. The checks, the review and auto-merge resume by themselves."
  else
    echo "**The merge queue took this pull request out, and it no longer merges cleanly with \`main\`.**"
    echo
    echo "Please merge \`main\` into the branch and push. Auto-merge comes back on by itself, and the pull request goes back into the queue, once the new head's required checks are green."
  fi
  echo
  echo "${MARKER_PREFIX}${head} -->"
}

# notify <pr> <head> <ejected|conflicting>: one note per head, never two.
# Uses dry and work from sweep; counts posts in commented.
notify() {
  local pr=$1 head=$2 kind=$3
  if ! "$GH" api --paginate "repos/$REPO/issues/$pr/comments?per_page=100" --jq '.[].body' \
         >"$work/comments.txt" 2>/dev/null; then
    warn "PR #$pr: conflicts with main, but its comments could not be read; not commenting"
    return 0
  fi
  if grep -qF -- "${MARKER_PREFIX}${head} -->" "$work/comments.txt"; then
    echo "PR #$pr -> SKIP conflict-already-told"
    return 0
  fi
  if [[ $dry == 1 ]]; then
    echo "PR #$pr -> COMMENT $kind (dry run: not posted)"
    return 0
  fi
  comment "$head" "$kind" >"$work/comment.md"
  if "$GH" pr comment "$pr" --repo "$REPO" --body-file "$work/comment.md" >/dev/null 2>"$work/err.txt"; then
    commented=$((commented + 1))
    echo "PR #$pr -> COMMENT $kind: asked the author to merge main"
  else
    warn "PR #$pr: could not post the merge-main note: $(tr '\n' ' ' <"$work/err.txt" | cut -c1-200)"
  fi
}

sweep() {
  local dry=0 owner name delay
  [[ "${1:-}" == --dry-run ]] && dry=1
  warn() { echo "::warning::queue-reentry: $*"; }
  [[ "${REPO:-}" == */* ]] || { warn "REPO is not set; nothing swept"; return 0; }
  owner=${REPO%/*} name=${REPO#*/}
  delay=${REENTRY_RETRY_DELAY:-5}
  [[ "$delay" =~ ^[0-9]+$ ]] || delay=5
  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT
  [[ -z "$bad_env" ]] || warn "not whole numbers, so the defaults are used:$bad_env"

  if ! jq -e '[.contexts[]? | strings] | length > 0' "$required_file" >/dev/null 2>&1; then
    warn "could not read the required checks from $required_file; nothing swept"
    return 0
  fi

  if ! "$GH" api graphql --paginate -F owner="$owner" -F name="$name" -f query="$LIST_QUERY" \
         >"$work/list.json" 2>"$work/err.txt"; then
    warn "could not list open pull requests: $(tr '\n' ' ' <"$work/err.txt" | cut -c1-200)"
    return 0
  fi
  if ! jq -s -e 'all(.[]; (.data.repository.pullRequests.nodes | type) == "array")' \
         "$work/list.json" >/dev/null 2>&1; then
    warn "the list of open pull requests was unreadable: $(tr '\n' ' ' <"$work/list.json" | cut -c1-200)"
    return 0
  fi
  # A dispatch can limit every path to one pull request (ONLY_PR).
  if [[ -n "${ONLY_PR:-}" ]]; then
    if [[ ! "$ONLY_PR" =~ ^[0-9]+$ ]]; then
      warn "ONLY_PR is not a pull request number; nothing swept"
      return 0
    fi
    if ! jq --argjson n "$((10#$ONLY_PR))" '.data.repository.pullRequests.nodes |= map(select(.number == $n))' \
           "$work/list.json" >"$work/only.json" 2>/dev/null; then
      warn "could not limit the sweep to #$ONLY_PR; nothing swept"
      return 0
    fi
    mv "$work/only.json" "$work/list.json"
    echo "Only pull request #$((10#$ONLY_PR))"
  fi
  jq -s -r "$ELIGIBLE_DEF"'
    [.[].data.repository.pullRequests.nodes[] | select(precheck == "eligible") | .number] | .[]' \
    "$work/list.json" >"$work/candidates.txt" 2>/dev/null || :
  local open candidates
  open=$(jq -s '[.[].data.repository.pullRequests.nodes[]] | length' "$work/list.json")
  candidates=$(grep -c . "$work/candidates.txt")
  echo "Open pull requests: $open; last taken out by the queue with auto-merge off: $candidates"

  local pr try v head enabled=0 commented=0 enqueued=0
  while read -r pr; do
    [[ "$pr" =~ ^[0-9]+$ ]] || continue
    v=
    rm -f "$work/pr.json"
    # GitHub works out mergeability lazily and answers UNKNOWN meanwhile; ask
    # again a couple of times before leaving it to the next sweep.
    for try in 1 2 3; do
      if "$GH" api graphql -F owner="$owner" -F name="$name" -F number="$pr" \
           -f query="$DETAIL_QUERY" >"$work/detail.json" 2>"$work/err.txt" \
         && jq -e '.data.repository.pullRequest | type == "object"' "$work/detail.json" >/dev/null 2>&1; then
        jq '.data.repository.pullRequest' "$work/detail.json" >"$work/pr.json"
        v=$(verdict "$work/pr.json")
      else
        v="SKIP could-not-read-pr"
      fi
      [[ "$v" == "SKIP mergeability-unknown" && "$try" -lt 3 ]] || break
      sleep "$delay"
    done
    head=$(jq -r '.headRefOid // ""' "$work/pr.json" 2>/dev/null) || head=

    case "$v" in
      ENABLE)
        if [[ $dry == 1 ]]; then
          echo "PR #$pr -> ENABLE (dry run: auto-merge left off)"
          continue
        fi
        if "$GH" api graphql -f id="$(jq -r '.id' "$work/pr.json")" -f head="$head" \
             -f query='mutation($id:ID!,$head:GitObjectID!){
               enablePullRequestAutoMerge(input:{pullRequestId:$id, expectedHeadOid:$head}){
                 clientMutationId } }' >/dev/null 2>"$work/err.txt"; then
          enabled=$((enabled + 1))
          echo "PR #$pr -> ENABLE: auto-merge back on at ${head:0:10}; it goes back into the queue"
        else
          warn "PR #$pr: could not turn auto-merge back on: $(tr '\n' ' ' <"$work/err.txt" | cut -c1-200)"
        fi
        ;;
      COMMENT) notify "$pr" "$head" ejected ;;
      "SKIP could-not-read-pr")
        warn "PR #$pr: could not read the pull request: $(cat "$work/err.txt" "$work/detail.json" 2>/dev/null | tr '\n' ' ' | cut -c1-200)"
        ;;
      *) echo "PR #$pr -> $v" ;;
    esac
  done <"$work/candidates.txt"

  # Waiting on auto-merge but conflicting with main: no checks run, so say so.
  # Read from the list alone; UNKNOWN mergeability waits for a later sweep.
  jq -s -r --argjson hold "$HOLD_LABELS" "$CONFLICT_DEF"'
    [.[].data.repository.pullRequests.nodes[]
     | select(conflict_check($hold) == "conflicting") | "\(.number) \(.headRefOid)"] | .[]' \
    "$work/list.json" >"$work/conflicts.txt" 2>/dev/null || :
  local unknown
  unknown=$(jq -s -r --argjson hold "$HOLD_LABELS" "$CONFLICT_DEF"'
    [.[].data.repository.pullRequests.nodes[]
     | select(conflict_check($hold) == "mergeability-unknown")] | length' "$work/list.json" 2>/dev/null) || unknown='?'
  echo "Auto-merge on but conflicting with main: $(grep -c . "$work/conflicts.txt"); mergeability not known yet: $unknown"
  while read -r pr head; do
    [[ "$pr" =~ ^[0-9]+$ ]] || continue
    notify "$pr" "$head" conflicting
  done <"$work/conflicts.txt"

  local stuck_tried=0 armed=0
  enqueue_stuck
  arm_dependabot

  echo "Auto-merge back on: $enabled; asked to merge main: $commented; put in the queue: $enqueued; Dependabot armed: $armed"
}

# The stuck-green path: auto-merge on, every required check green, and GitHub
# never queued it. Uses dry, work, owner, name and warn from sweep; counts
# successful calls in enqueued.
enqueue_stuck() {
  local pr v head at by tried=0 deferred=() rerun_tried=0 reran=0 rerun_deferred=()
  enqueued=0
  # Oldest auto-merge first, so a capped sweep serves the longest wait.
  jq -s -r --argjson hold "$HOLD_LABELS" --argjson now "$now" --argjson stuck "$stuck_minutes" \
       --arg app "$actor" "$STUCK_DEF"'
    [.[].data.repository.pullRequests.nodes[]
     | select(stuck_pre($hold; $now; $stuck; $app) == "eligible")]
    | sort_by(.autoMergeRequest.enabledAt, .number) | .[].number' \
    "$work/list.json" >"$work/stuck.txt" 2>/dev/null || :
  echo "Auto-merge on for ${stuck_minutes}+ minutes, mergeable and not queued: $(grep -c . "$work/stuck.txt")"

  while read -r pr; do
    [[ "$pr" =~ ^[0-9]+$ ]] || continue
    rm -f "$work/pr.json" "$work/comments.txt"
    if ! "$GH" api graphql -F owner="$owner" -F name="$name" -F number="$pr" \
           -f query="$STUCK_QUERY" >"$work/detail.json" 2>"$work/err.txt" \
       || ! jq -e '.data.repository.pullRequest | type == "object"' "$work/detail.json" >/dev/null 2>&1; then
      warn "PR #$pr: could not read the pull request: $(cat "$work/err.txt" "$work/detail.json" 2>/dev/null | tr '\n' ' ' | cut -c1-200)"
      continue
    fi
    jq '.data.repository.pullRequest' "$work/detail.json" >"$work/pr.json"
    # A newest run cancelled over a green one: re-run it instead of a try
    # GitHub would refuse.
    rerun_cancelled "$pr" && continue
    v=$(stuck_verdict "$work/pr.json")
    if [[ "$v" != ENQUEUE ]]; then
      echo "PR #$pr -> $v"
      continue
    fi
    head=$(jq -r '.headRefOid' "$work/pr.json")
    if ! "$GH" api --paginate "repos/$REPO/issues/$pr/comments?per_page=100" --jq '.[].body' \
           >"$work/comments.txt" 2>/dev/null; then
      warn "PR #$pr: left out of the queue with every required check green, but its comments could not be read; not queueing"
      continue
    fi
    v=$(stuck_verdict "$work/pr.json" "$work/comments.txt")
    if [[ "$v" != ENQUEUE ]]; then
      echo "PR #$pr -> $v"
      continue
    fi
    if ((tried >= max_enqueues)); then
      deferred+=("#$pr")
      continue
    fi
    tried=$((tried + 1))
    at=$(jq -r '.autoMergeRequest.enabledAt // "?"' "$work/pr.json")
    by=$(jq -r '.autoMergeRequest.enabledBy.login // "?"' "$work/pr.json")
    local line="PR #$pr -> ENQUEUE: auto-merge armed by $by at $at, head $head"
    if [[ $dry == 1 ]]; then
      echo "$line (dry run: not queued)"
      continue
    fi
    echo "$line"
    [[ -n "${GITHUB_STEP_SUMMARY:-}" ]] && echo "- $line" >>"$GITHUB_STEP_SUMMARY"
    local kind=enqueued
    if "$GH" api graphql -f id="$(jq -r '.id' "$work/pr.json")" -f head="$head" \
         -f query='mutation($id:ID!,$head:GitObjectID!){
           enqueuePullRequest(input:{pullRequestId:$id, expectedHeadOid:$head}){
             clientMutationId } }' >/dev/null 2>"$work/err.txt"; then
      enqueued=$((enqueued + 1))
      echo "PR #$pr -> ENQUEUE: put in the merge queue at ${head:0:10}"
    elif "$GH" api graphql -F owner="$owner" -F name="$name" -F number="$pr" \
           -f query='query($owner:String!,$name:String!,$number:Int!){ repository(owner:$owner,name:$name){
             pullRequest(number:$number){ isInMergeQueue } } }' 2>/dev/null \
         | jq -e '.data.repository.pullRequest.isInMergeQueue == true' >/dev/null 2>&1; then
      # GitHub queued it by itself since it was read: not a refusal, no note.
      echo "PR #$pr -> already in the queue (GitHub queued it since it was read)"
      continue
    else
      kind=enqueue-failed
      echo "::warning title=queue-reentry::stuck-green enqueue failed #$pr head=$head"
      echo "PR #$pr: $(tr '\n' ' ' <"$work/err.txt" | cut -c1-200)"
    fi
    # One try a head, worked or not: the note carries the marker.
    comment "$head" "$kind" >"$work/comment.md"
    "$GH" pr comment "$pr" --repo "$REPO" --body-file "$work/comment.md" >/dev/null 2>"$work/err.txt" \
      || warn "PR #$pr: could not leave the enqueue note: $(tr '\n' ' ' <"$work/err.txt" | cut -c1-200)"
  done <"$work/stuck.txt"
  stuck_tried=$tried
  if ((${#deferred[@]} > 0)); then
    echo "Stuck-green: $max_enqueues a sweep; deferred: ${deferred[*]}"
  fi
  if ((rerun_tried > 0 || ${#rerun_deferred[@]} > 0)); then
    echo "Cancelled required runs re-run: $reran"
  fi
  if ((${#rerun_deferred[@]} > 0)); then
    echo "Cancelled-run re-runs: $max_reruns a sweep; deferred: ${rerun_deferred[*]}"
  fi
}

# GH with RERUN_TOKEN when it is set: the run read and the re-run need Actions
# access, which the merge-tail app does not have.
rerun_gh() {
  if [[ -n "${RERUN_TOKEN:-}" ]]; then
    GH_TOKEN=$RERUN_TOKEN "$GH" "$@"
  else
    "$GH" "$@"
  fi
}

# The cancelled-run path for the pull request in $work/pr.json. Returns 0 when
# it dealt with it this sweep (re-ran, deferred, or could not read and so did
# nothing), 1 to leave it to the stuck-green path. Uses dry, work and warn
# from sweep, and rerun_tried, reran and rerun_deferred from enqueue_stuck.
rerun_cancelled() {
  local pr=$1 v head id info attempt concl sha ids=() todo=()
  v=$(rerun_verdict "$work/pr.json")
  [[ "$v" == "RERUN "* ]] || return 1
  head=$(jq -r '.headRefOid' "$work/pr.json")
  if [[ $dry != 1 && -z "${RERUN_TOKEN:-}" ]]; then
    warn "PR #$pr: a cancelled run hides a green required check, but there is no RERUN_TOKEN; not re-run"
    return 1
  fi
  read -r -a ids <<<"${v#RERUN }"
  # Each run read again just before acting: still attempt 1, still cancelled,
  # still this head. An attempt 2 was re-run already: never twice.
  for id in "${ids[@]}"; do
    if [[ ! "$id" =~ ^[0-9]+$ ]]; then
      echo "PR #$pr -> SKIP rerun-unreadable"
      return 0
    fi
    if ! info=$(rerun_gh api "repos/$REPO/actions/runs/$id" \
                  --jq '"\(.run_attempt) \(.conclusion) \(.head_sha)"' 2>"$work/err.txt"); then
      warn "PR #$pr: could not read run $id: $(tr '\n' ' ' <"$work/err.txt" | cut -c1-200)"
      return 0
    fi
    read -r attempt concl sha <<<"$info"
    if [[ "$attempt" != 1 ]]; then
      echo "PR #$pr -> SKIP already-rerun run=$id"
      return 1
    fi
    if [[ "$sha" != "$head" || "$concl" != cancelled ]]; then
      echo "PR #$pr -> SKIP rerun-run-changed run=$id"
      return 0
    fi
    todo+=("$id")
  done
  if ((rerun_tried >= max_reruns)); then
    rerun_deferred+=("#$pr")
    return 0
  fi
  rerun_tried=$((rerun_tried + 1))
  local line="PR #$pr -> RERUN: cancelled run ${todo[*]} hides green required checks at head $head"
  if [[ $dry == 1 ]]; then
    echo "$line (dry run: not re-run)"
    return 0
  fi
  echo "$line"
  [[ -n "${GITHUB_STEP_SUMMARY:-}" ]] && echo "- $line" >>"$GITHUB_STEP_SUMMARY"
  for id in "${todo[@]}"; do
    if rerun_gh api -X POST "repos/$REPO/actions/runs/$id/rerun" >/dev/null 2>"$work/err.txt"; then
      reran=$((reran + 1))
      echo "PR #$pr -> RERUN: re-ran run $id at ${head:0:10}; GitHub queues it once that is green"
    else
      echo "::warning title=queue-reentry::cancelled-run rerun failed #$pr head=$head run=$id"
      echo "PR #$pr: $(tr '\n' ' ' <"$work/err.txt" | cut -c1-200)"
    fi
  done
  return 0
}

# The Dependabot path: auto-merge on at open, pinned to the head. Uses dry,
# work, owner, name and warn from sweep, and what the stuck-green path left of
# the per-sweep cap (stuck_tried); counts successful calls in armed.
arm_dependabot() {
  local pr v head left tried=0 deferred=()
  armed=0
  left=$((max_enqueues - stuck_tried))
  ((left > 0)) || left=0
  # Lowest number first, so a capped sweep serves the longest wait.
  jq -s -r --argjson hold "$HOLD_LABELS" --arg app "$actor" "$ARM_DEF"'
    [.[].data.repository.pullRequests.nodes[]
     | select(arm_pre($hold; $app) == "eligible") | .number] | sort | .[]' \
    "$work/list.json" >"$work/arm.txt" 2>/dev/null || :
  echo "Dependabot, auto-merge off, mergeable, never queued: $(grep -c . "$work/arm.txt")"

  while read -r pr; do
    [[ "$pr" =~ ^[0-9]+$ ]] || continue
    rm -f "$work/pr.json"
    if ! "$GH" api graphql -F owner="$owner" -F name="$name" -F number="$pr" \
           -f query="$ARM_QUERY" >"$work/detail.json" 2>"$work/err.txt" \
       || ! jq -e '.data.repository.pullRequest | type == "object"' "$work/detail.json" >/dev/null 2>&1; then
      warn "PR #$pr: could not read the pull request: $(cat "$work/err.txt" "$work/detail.json" 2>/dev/null | tr '\n' ' ' | cut -c1-200)"
      continue
    fi
    jq '.data.repository.pullRequest' "$work/detail.json" >"$work/pr.json"
    v=$(arm_verdict "$work/pr.json")
    if [[ "$v" != ARM ]]; then
      echo "PR #$pr -> $v"
      continue
    fi
    if ((tried >= left)); then
      deferred+=("#$pr")
      continue
    fi
    tried=$((tried + 1))
    head=$(jq -r '.headRefOid' "$work/pr.json")
    if [[ $dry == 1 ]]; then
      echo "PR #$pr -> ARM at ${head:0:10} (dry run: auto-merge left off)"
      continue
    fi
    if "$GH" api graphql -f id="$(jq -r '.id' "$work/pr.json")" -f head="$head" \
         -f query='mutation($id:ID!,$head:GitObjectID!){
           enablePullRequestAutoMerge(input:{pullRequestId:$id, expectedHeadOid:$head}){
             clientMutationId } }' >/dev/null 2>"$work/err.txt"; then
      armed=$((armed + 1))
      echo "PR #$pr -> ARM: auto-merge on at ${head:0:10}; it merges once every required check is green"
      [[ -n "${GITHUB_STEP_SUMMARY:-}" ]] && echo "- PR #$pr: Dependabot pull request armed at $head" >>"$GITHUB_STEP_SUMMARY"
    else
      echo "::warning title=queue-reentry::dependabot arm failed #$pr head=$head"
      echo "PR #$pr: $(tr '\n' ' ' <"$work/err.txt" | cut -c1-200)"
    fi
  done <"$work/arm.txt"
  if ((${#deferred[@]} > 0)); then
    echo "Dependabot: $max_enqueues a sweep with stuck-green; deferred: ${deferred[*]}"
  fi
}

cmd=${1:-}
shift || :
case "$cmd" in
  verdict)
    [[ -n "${1:-}" ]] || usage
    verdict "$1"
    ;;
  conflict-verdict)
    [[ -n "${1:-}" ]] || usage
    conflict_verdict "$1"
    ;;
  stuck-verdict)
    [[ -n "${1:-}" ]] || usage
    stuck_verdict "$1" "${2:-}"
    ;;
  rerun-verdict)
    [[ -n "${1:-}" ]] || usage
    rerun_verdict "$1"
    ;;
  arm-verdict)
    [[ -n "${1:-}" ]] || usage
    arm_verdict "$1"
    ;;
  comment)
    [[ -n "${1:-}" ]] || usage
    case "${2:-ejected}" in ejected | conflicting | enqueued | enqueue-failed) ;; *) usage ;; esac
    comment "$1" "${2:-ejected}"
    ;;
  sweep) sweep "${1:-}" ;;
  *) usage ;;
esac
