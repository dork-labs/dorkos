#!/usr/bin/env bash
# watch-prs.sh — watch pull requests to merge completion, reporting state
# TRANSITIONS (never once-per-PR "seen" dedup: a PR that fails, recovers,
# and fails again reports every turn).
#
# Usage:
#   watch-prs.sh [--interval SECONDS] [--max-cycles N] [--once]
#                [--exit-on-action | --no-exit-on-action] PR [PR...]
#   watch-prs.sh --classify        # test seam: JSON snapshot on stdin -> event token
#   watch-prs.sh --remedy TOKEN [PR]
#                                  # test seam: print the remedy text the watch
#                                  # loop prints after TOKEN (empty for an
#                                  # informational token); PR fills in <n>
#   watch-prs.sh --probe PR        # test seam: run the real collection path for
#                                  # one PR (gh pr checks + the GraphQL query) and
#                                  # print its classify() input JSON. Read-only —
#                                  # same network calls the watch loop makes, no
#                                  # state kept, nothing mutated. Takes EXACTLY
#                                  # one PR; a missing or extra argument is a
#                                  # usage error, not a silent first-wins pick.
#                                  # Exits non-zero when the snapshot is ERR.
#
# One line per state TRANSITION on stdout (pipe into the Monitor tool or a
# notification hook): `PR #n -> TOKEN :: remedy` when the state asks
# something of you, `PR #n -> TOKEN` when it is informational. Silence means
# "same state as last cycle", so pair it with --max-cycles / a timeout that
# ANNOUNCES expiry: silence is never success. Exits 0 when every watched PR
# is MERGED or CLOSED.
#
# Exit-on-action (DOR-2558). A harness tells an agent about a background
# shell only when it exits, so a watcher that keeps looping after a PR needs
# action writes its best line to a file nobody reads (#2333 and #2335 sat
# ejected and conflicting for hours that way). With --exit-on-action, the
# watcher finishes the cycle, so every PR still gets its line, then prints
#   NEEDS ACTION: PR #n TOKEN[, PR #m TOKEN]. Act on each line above, ...
# and exits 10 once any PR enters a state that needs a hand: EJECTED(...),
# EJECTED_REPEAT(...), CONFLICTING, FAILING(...), CANCELLED(...),
# AUTO_MERGE_OFF[(...)] or WATCHER BLIND. Every other state waits on someone
# or something else (a hold's owner, the queue, running checks), so the
# watch goes on. Key on the NEEDS ACTION line, not on the exit code alone:
# 10 is a code neither jq nor gh uses, but a crash can still exit non-zero. It is ON by default when stdout is not a TTY (a background task,
# a pipe, a Monitor) and OFF on a terminal; --no-exit-on-action keeps a
# streaming watch off a TTY. Run it in the background, act on the line that
# woke you, then launch it again: an ejection already seen at launch is not
# reported twice, so a relaunch waits for the next change. A PR still in a
# needs-action state at launch wakes you on the first cycle, so when the
# action you chose is to wait (main is red too), leave that PR out of the
# relaunch, and after `gh run rerun` relaunch only once the rerun shows as
# pending, or the old red wakes you again at once.
#
# Exit codes: 0 all settled, or --once finished a cycle with nothing that
# needs action (PRs may still be open); 2 usage; 3 --max-cycles expired;
# 4 `gh repo view` failed; 10 a PR needs action (exit-on-action);
# 1 --probe saw ERR.
#
# Every remedy is load-aware on purpose. One push to a PR starts 19 to 25
# Actions jobs against a 60-job pool shared by every agent, so no remedy here
# tells you to push an empty commit, update a branch, or merge around the
# queue. The remedy text lives in remedy() below; `--remedy TOKEN` prints it
# and the fixture test pins it.
#
# Event vocabulary (stable; the fixture test pins it), in precedence order:
#   MERGED                     terminal, the good end
#   CLOSED                     terminal, closed without merging
#   EJECTED(reason)            the merge queue dropped the PR; nothing else
#                              reports this (no webhook, no check goes red).
#                              For failed_checks, read the failing job before
#                              acting: 85% re-pass unchanged, and
#                              queue-reentry.yml re-queues the head once green
#   EJECTED_REPEAT(failed_checks,k)
#                              k >= 2 failed-checks ejections with no new
#                              commit in between: now check whether the same
#                              job failed each time, and treat that as real
#   CONFLICTING                needs main merged in; a conflicting PR gets NO CI and
#                              NO automated review
#   FAILING(name,...)          PR check failures (standing Vercel reds
#                              excluded); read the log before acting
#   CANCELLED(name,...)        a cancelled check is not a pass, so the PR
#                              cannot merge while it stands: re-run it
#   STUCK_UNMERGEABLE          in the queue with entry state UNMERGEABLE, a
#                              dead entry that keeps its position and would
#                              otherwise read as a healthy QUEUED
#   STALLED_IN_QUEUE(m)        queued for m >= 90 minutes (the queue's p90 is
#                              about 55); a queue or runner stall, not your PR
#   HELD_BY_LABEL(label[,armed])
#                              hold / do-not-merge / wip / blocked is on the PR.
#                              ",armed" means auto-merge is on anyway: the
#                              required not-held check stops `hold`, but the
#                              queue reads no other label
#   UNRESOLVED_THREADS(n[,armed])
#                              unresolved review threads, outdated ones
#                              included. Nothing waits on them: ",armed" means
#                              armed or queued, so it merges with them open.
#                              A green unarmed PR with threads reads as
#                              AUTO_MERGE_OFF, which ranks above the unarmed
#                              form
#   AUTO_MERGE_OFF             green (CLEAN, or UNSTABLE with only the excluded
#                              Vercel check red) with auto-merge off, so
#                              nothing will merge it (UNARMED_CLEAN before
#                              DOR-2558). The
#                              remedy reads main's ci/required-checks.json the
#                              way scripts/open-pr.sh does: once main requires
#                              not-held, release-window and pr-gates, a head
#                              the queue took out is queue-reentry.yml's to
#                              re-queue, and the other cases are "The hand
#                              arm" in this skill's SKILL.md; until then the
#                              maintainer merges, and nobody arms by hand.
#                              Never merge it directly
#   AUTO_MERGE_OFF(ejected,k)  the same, on a head the queue ejected k times
#                              for failed checks since its last commit: k=1,
#                              read the job; queue-reentry.yml re-queues it
#                              once green. k>=2, fix and push;
#                              queue-repeat-guard.yml keeps the head out
#   AUTO_MERGE_OFF(dequeued,reason)
#                              the same, after the latest queue removal since
#                              the last commit was not a failed-checks one
#                              (manual, checks_timed_out, ...): read why, and
#                              no command to re-queue comes with it
#   QUEUED(pos)                entered the merge queue (informational)
#   PENDING                    checks running / mergeability being computed;
#                              UNKNOWN mergeStateStatus is retry-not-terminal
#   RECOVERED                  was failing, conflicting, cancelled, stuck,
#                              stalled or blind last cycle, healthy now
#   WATCHER BLIND(k cycles)    the gh calls failed k cycles running (auth,
#                              network, rate limit): the watcher cannot see
#                              and says so instead of going quiet
set -euo pipefail

USAGE="usage: watch-prs.sh [--interval s] [--max-cycles n] [--once] [--exit-on-action | --no-exit-on-action] PR... | --classify | --remedy TOKEN [PR] | --probe PR"
usage() {
  printf '%s\n' "$USAGE"
}
usage_error() {
  [ $# -eq 0 ] || printf 'error: %s\n' "$*" >&2
  usage >&2
  exit 2
}
is_non_negative_integer() {
  local value="$1"
  case "$value" in
    '' | *[!0-9]* | 0[0-9]*) return 1 ;;
  esac
  [ ${#value} -lt 10 ] || { [ ${#value} -eq 10 ] && [[ "$value" < "2147483648" ]]; }
}

DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
INTERVAL=60
MAX_CYCLES=0 # 0 = unbounded (caller supplies the timeout)
ONCE=0
EXIT_ON_ACTION="" # empty = decided below from whether stdout is a TTY
CLASSIFY=0
REMEDY=""
PROBE=""
PRS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --interval)
      [ $# -ge 2 ] || usage_error "--interval requires a positive integer up to 2147483647"
      is_non_negative_integer "$2" && [ "$2" != 0 ] || usage_error "--interval requires a positive integer up to 2147483647"
      INTERVAL="$2"
      shift 2 ;;
    --max-cycles)
      [ $# -ge 2 ] || usage_error "--max-cycles requires a non-negative integer up to 2147483647"
      is_non_negative_integer "$2" || usage_error "--max-cycles requires a non-negative integer up to 2147483647"
      MAX_CYCLES="$2"
      shift 2 ;;
    --once) ONCE=1; shift ;;
    --exit-on-action) EXIT_ON_ACTION=1; shift ;;
    --no-exit-on-action) EXIT_ON_ACTION=0; shift ;;
    -h | --help) usage; exit 0 ;;
    --classify) CLASSIFY=1; shift ;;
    --remedy)
      REMEDY="${2:-}"
      [ -n "$REMEDY" ] || usage_error "--remedy requires a token"
      shift 2 ;;
    --probe)
      PROBE="${2:-}"
      [ -n "$PROBE" ] || usage_error "--probe requires exactly one PR"
      case "$PROBE" in -*) usage_error "--probe requires exactly one PR" ;; esac
      shift 2 ;;
    -*) usage_error "unknown option: $1" ;;
    *) PRS+=("$1"); shift ;;
  esac
done

# On by default exactly when nobody is watching the terminal: a background
# task, a pipe or a Monitor reads stdout without a TTY.
if [ -z "$EXIT_ON_ACTION" ]; then
  if [ -t 1 ]; then EXIT_ON_ACTION=0; else EXIT_ON_ACTION=1; fi
fi

# Minutes in the queue past which a queued PR is reported stalled. The queue's
# p90 from entry to merge is about 55 minutes and its check timeout is 120, so
# 90 is well past normal and still before GitHub gives up on the entry.
STALL_MINUTES=90
# Labels that mean "do not land this yet". Mirror of HOLD_LABELS in
# scripts/should-arm-automerge.sh (queue-repeat-guard runs it); keep the two
# in step. Only `hold` is enforced by a required check (not-held).
HOLD_LABELS='["hold","do-not-merge","do not merge","wip","blocked"]'
# The checks main must require before auto-merge is safe to turn on: they
# make a hold, a freeze or a missing sign-off stop a merge by themselves.
# Mirror of AUTO_MERGE_GATES in scripts/open-pr.sh; keep the two in step.
AUTO_MERGE_GATES="not-held release-window pr-gates"

# auto_merge_absent: the AUTO_MERGE_GATES that origin/main does not require
# yet, read from the ci/required-checks.json of the repo this script lives
# in, the same file open-pr.sh reads. Empty means auto-merge is live;
# "unreadable" means the file could not be read, which is treated as not live.
auto_merge_absent() {
  local json gate absent=""
  json=$(git -C "$DIR" show origin/main:ci/required-checks.json 2>/dev/null) || { printf 'unreadable'; return; }
  for gate in $AUTO_MERGE_GATES; do
    jq -e --arg g "$gate" '.contexts | index($g)' >/dev/null 2>&1 <<<"$json" || absent="$absent $gate"
  done
  printf '%s' "${absent# }"
}

# needs_action: the tokens exit-on-action stops for. Each asks the PR's
# author (or whoever they report to) to do something now; the rest wait on
# someone or something else, and waking an agent for them would teach it to
# ignore the watcher.
needs_action() {
  case "$1" in
    EJECTED* | CONFLICTING | FAILING* | CANCELLED* | AUTO_MERGE_OFF* | WATCHER\ BLIND*) return 0 ;;
  esac
  return 1
}

# classify: pure state machine over one JSON snapshot. The network layer
# below builds the same shape, so fixtures exercise the real decision path.
# Shape: {state, mergeState, failing: [names], cancelled: [names],
#         unresolvedThreads: n, labels: [names], queued: bool,
#         queuePos: n|null, queueState: str|null, queuedMinutes: n|null,
#         autoMerge: bool, ejectionReason: str|null,
#         failedEjectionsSinceChange: n}
# Fields added after the first release default when absent, so an older
# fixture still classifies the way it always did.
classify() {
  jq -r --argjson hold "$HOLD_LABELS" --argjson stall "$STALL_MINUTES" '
    ((.labels // []) | map(ascii_downcase)) as $labels
    | ([$hold[] | select(. as $h | $labels | index($h))] | first) as $heldBy
    | ((.autoMerge // false) or (.queued // false)) as $armed
    # Green and nothing will merge it. UNSTABLE is CLEAN with a non-required
    # check red; any red but the excluded Vercel check is FAILING above.
    | ((.mergeState == "CLEAN" or .mergeState == "UNSTABLE") and ((.autoMerge // false) | not) and ((.queued // false) | not)) as $off
    | if .state == "MERGED" then "MERGED"
    elif .state == "CLOSED" then "CLOSED"
    # An ejection outranks everything below it: it is the one event nothing
    # else reports. A failed-checks ejection is usually a flake (85% re-pass
    # unchanged), so a repeat with no new commit in between gets its own
    # token rather than the same one twice.
    elif .ejectionReason == "failed_checks" and (.failedEjectionsSinceChange // 1) >= 2
      then "EJECTED_REPEAT(failed_checks,\(.failedEjectionsSinceChange))"
    elif .ejectionReason != null then "EJECTED(\(.ejectionReason))"
    elif .mergeState == "DIRTY" then "CONFLICTING"
    elif (.failing | length) > 0 then "FAILING(\(.failing | join(",")))"
    # A cancelled check is not a pass, so the PR cannot merge while it
    # stands: a stall the author has to see.
    elif ((.cancelled // []) | length) > 0 then "CANCELLED(\(.cancelled | join(",")))"
    # A queued entry GitHub has marked UNMERGEABLE is stuck: it will never
    # merge and nothing else reports it — the entry still carries a position,
    # so without this branch it reads as a healthy QUEUED (a false green).
    # Precedence EJECTED > CONFLICTING > FAILING > STUCK_UNMERGEABLE:
    # EJECTED/CONFLICTING/FAILING each name a MORE specific cause of the same
    # stuck-ness (already dropped from the queue / a dirty tree / a named red
    # check), so when one of those is also true it is the better report. Above
    # STALLED_IN_QUEUE and QUEUED because UNMERGEABLE is a definite dead entry,
    # not "queued but slow". Fires ONLY on the explicit "UNMERGEABLE" string.
    elif .queued and (.queueState == "UNMERGEABLE") then "STUCK_UNMERGEABLE"
    # Measured by queue AGE, from enqueuedAt on the queue entry itself. The
    # old test (zero `gh pr checks` rows) could never fire: those rows are
    # the pull_request checks of the PR head, which every queued PR has by
    # definition, and merge-group runs never appear there.
    elif .queued and ((.queuedMinutes // 0) >= $stall) then "STALLED_IN_QUEUE(\(.queuedMinutes))"
    elif $heldBy != null and $armed then "HELD_BY_LABEL(\($heldBy),armed)"
    elif $heldBy != null then "HELD_BY_LABEL(\($heldBy))"
    elif (.unresolvedThreads // 0) > 0 and $armed then "UNRESOLVED_THREADS(\(.unresolvedThreads),armed)"
    # Any queue removal turns auto-merge off. The latest removal since the
    # last commit decides the advice: after a failed-checks ejection it is
    # the ejection rule (read the job; queue-reentry.yml re-queues it, never
    # after a repeat); after a manual or timed-out removal there is no
    # re-queue command at all.
    elif $off and ((.lastRemovalReasonSinceChange // "failed_checks") != "failed_checks")
      then "AUTO_MERGE_OFF(dequeued,\(.lastRemovalReasonSinceChange))"
    elif $off and ((.failedEjectionsSinceChange // 0) >= 1)
      then "AUTO_MERGE_OFF(ejected,\(.failedEjectionsSinceChange))"
    elif $off then "AUTO_MERGE_OFF"
    # Below AUTO_MERGE_OFF: threads block nothing now, so a green unarmed PR
    # with threads is first of all a PR nothing will merge.
    elif (.unresolvedThreads // 0) > 0 then "UNRESOLVED_THREADS(\(.unresolvedThreads))"
    elif .queued then "QUEUED(\(.queuePos // "?"))"
    else "PENDING"
    end'
}

# remedy: the exact text printed after a token, or nothing for an
# informational one. $1 = token, $2 = PR number (fills <n>; optional).
remedy() {
  local token=$1 n=${2:-<n>} text=""
  case "$token" in
    'EJECTED(failed_checks)')
      text="Ejected by a failed check in the merge queue. Most of these (85% over 30 days) pass unchanged on re-entry, and queue-reentry.yml turns auto-merge back on once the head is green and mergeable (at most twice per head), so do not re-queue it yourself. Do not push and do not rerun. Read the failing merge-group job first: if it covers a package you changed, run its tests locally and fix only if they fail. Green PR checks do not prove it is not yours: the browser tests run only in the queue." ;;
    EJECTED_REPEAT*)
      text="Ejected again for failed checks with no new commit in between. Find the failing job in each merge-group run: gh run list --event merge_group -L 100 --json headBranch,name,conclusion,databaseId, keeping rows whose headBranch contains pr-$n-. The same job each time: treat it as real and do not re-queue it; it is a regression only the queue can see, and queue-repeat-guard.yml keeps this head out. Read the log, reproduce it locally, fix and push. Only if that job is red on main too, wait for the fix there; the requeue-ok label then lets this head back in. Different jobs: likely flaky, and queue-reentry.yml re-queues the head once it is green (at most twice per head)." ;;
    'EJECTED(merge_conflict)' | 'EJECTED(invalid_merge_commit)' | 'EJECTED(git_tree_invalid)')
      text="Merge main into the branch (a merge, not a rebase) and push. The ejection turned auto-merge off; queue-reentry.yml turns it back on once the new head is green and merges cleanly." ;;
    'EJECTED(manual)')
      text="Someone took this PR out of the queue on purpose. Read the timeline and comments, and do not put it back yourself." ;;
    'EJECTED(checks_timed_out)')
      text="The queue timed out waiting for checks: a queue or runner stall, not your PR. Do not push and do not rerun. Once the stall clears, queue-reentry.yml turns auto-merge back on for a green head. If it repeats, check githubstatus.com." ;;
    EJECTED*)
      text="Read the PR timeline for the reason before acting. Do not push to re-roll the queue." ;;
    CONFLICTING)
      text="Merge main into the branch (a merge, not a rebase) and push. A conflicting PR runs no CI and no review, so if no review has ever run on this PR, add the re-review label after the push." ;;
    FAILING*)
      text="Read the failing log first. Caused by your change: fix it and push. Not yours (the same job is red on main or on other PRs, or the log shows an infra error such as a lost runner): gh run rerun <run-id> --failed, once. If main was broken when this ran and is fixed now, merge main into the branch and push, because a rerun replays the old merge commit. Never push an empty commit." ;;
    CANCELLED*)
      text="A check was cancelled, and a cancelled check is not a pass, so the PR cannot merge while it stands. Re-run that run once: gh run rerun <run-id>." ;;
    STUCK_UNMERGEABLE)
      text="A dead queue entry that will never merge. If it is still here after 10 minutes, clear it with the dequeue recipe in the creating-pull-requests skill, then gh pr merge --auto --match-head-commit <head-sha> $n." ;;
    STALLED_IN_QUEUE*)
      text="Queued far longer than normal (the queue's p90 is about 55 minutes): a queue or runner stall, not your PR. Do not push, rerun or re-queue. Check githubstatus.com and the merge_group runs." ;;
    'HELD_BY_LABEL(hold,armed)')
      text="Auto-merge is on, and the required not-held check stops the merge while hold is on. Leave the label alone unless you added it and the reason is gone; the PR merges once it is lifted." ;;
    HELD_BY_LABEL*,armed\))
      text="Armed despite a hold label: only hold is stopped by a required check (not-held), so this merges once green. If the hold is real, disarm it: gh pr merge --disable-auto $n." ;;
    HELD_BY_LABEL*)
      text="A hold label is on this PR and auto-merge is off, so nothing will land it. Leave the label alone unless you added it and the reason is gone; whoever lifts it turns auto-merge on." ;;
    UNRESOLVED_THREADS*,armed\))
      text="Armed or queued: the queue does not wait for review threads, so this PR merges with them open. Fix them on the branch now, or note each as a ## Left out line in the PR body." ;;
    UNRESOLVED_THREADS*)
      text="Unresolved review threads, outdated ones included. Nothing waits on them: once auto-merge is on, this PR merges with them open. Address or resolve them." ;;
    'AUTO_MERGE_OFF(ejected,1)')
      text="Auto-merge went off when the queue ejected this head for failed checks. queue-reentry.yml turns it back on once the head is green and mergeable (at most twice per head), so do not turn it on yourself. Read the failing merge-group job first: if it covers a package you changed, run its tests locally and fix only if they fail. If you choose to wait (the same job is red on main), leave this PR out of the relaunch." ;;
    'AUTO_MERGE_OFF(ejected,'*)
      text="The queue ejected this head for failed checks more than once with no new commit in between. If the same job failed each time, it is real: read the log, reproduce it locally, fix it and push. Do not re-queue it. Only if that job is red on main too, wait for the fix there and leave this PR out of the relaunch." ;;
    'AUTO_MERGE_OFF(dequeued,manual)')
      text="Someone took this PR out of the queue on purpose, and that turned auto-merge off. Read the timeline and comments for why before doing anything; turning it back on is for whoever removed it, or for you once their reason is gone." ;;
    'AUTO_MERGE_OFF(dequeued,checks_timed_out)')
      text="The queue timed out waiting for checks, and that turned auto-merge off: a queue or runner stall, not your PR. Do not push or rerun. Check githubstatus.com and the merge_group runs, and leave this PR out of the relaunch until the stall has cleared." ;;
    'AUTO_MERGE_OFF(dequeued,'*)
      local reason=${token#AUTO_MERGE_OFF(dequeued,}
      reason=${reason%)}
      text="This PR left the queue ($reason), and that turned auto-merge off. Read the PR timeline for why before turning it back on." ;;
    AUTO_MERGE_OFF)
      local absent
      absent=$(auto_merge_absent)
      if [ -z "$absent" ]; then
        text="Green, but auto-merge is off, so nothing will merge it. If the queue took it out, queue-reentry.yml turns auto-merge back on once it is green and mergeable. For a draft you marked ready, a hold you lifted, or a push that turned it off, turn it on once: gh pr merge --auto --match-head-commit <head-sha> $n; main requires not-held, release-window and pr-gates, so a hold, a freeze or a missing Security sign-off still stops the merge. Never merge it directly."
      else
        [ "$absent" = unreadable ] && absent="the auto-merge gates (origin/main:ci/required-checks.json is unreadable here)"
        text="Green, and auto-merge is not live yet: main does not require $absent. Until it does, the maintainer merges it. Do not arm, queue or merge it yourself. Tell whoever you report to that it is ready, then stop watching it."
      fi ;;
    WATCHER\ BLIND*)
      text="The watcher cannot read GitHub (auth, network or rate limit). Check gh auth status and gh api rate_limit, and look at the PR directly: gh pr checks $n." ;;
  esac
  printf '%s' "$text"
}

# One report line: `PR #n -> TOKEN`, plus ` :: remedy` when there is one.
report() { # $1 = PR, $2 = prefix after "PR #n" (" ->" or " RECOVERED ->"), $3 = token
  local text
  text=$(remedy "$3" "$1")
  if [ -n "$text" ]; then
    printf 'PR #%s%s %s :: %s\n' "$1" "$2" "$3" "$text"
  else
    printf 'PR #%s%s %s\n' "$1" "$2" "$3"
  fi
}

if [ "$CLASSIFY" = 1 ]; then
  classify
  exit 0
fi

if [ -n "$REMEDY" ]; then
  remedy "$REMEDY" "${PRS[0]:-}"
  printf '\n'
  exit 0
fi

[ ${#PRS[@]} -gt 0 ] || [ -n "$PROBE" ] || usage_error
# --probe takes exactly one PR: a stray extra argument (e.g. `--probe 42 43`)
# must be a usage error, not a silent "PROBE wins, the rest is ignored".
if [ -n "$PROBE" ] && [ ${#PRS[@]} -gt 0 ]; then
  usage_error "--probe takes exactly one PR; got extra argument(s): ${PRS[*]}"
fi

# A watcher that dies must say so, not go quiet.
# `gh repo view` is the one call with no retry path below it — every other
# `gh`/API failure in this script degrades to a snapshot the loop already
# knows how to treat as transient (the {"state":"ERR"} sentinel, reported as
# WATCHER BLIND when it persists). This one runs once, before any PR is ever
# watched, so a silent failure here would exit the script with no output at
# all rather than an announced death.
REPO_JSON=$(gh repo view --json owner,name) || { echo "WATCHER DIED: gh repo view failed — check auth/network" >&2; exit 4; }
OWNER=$(jq -r .owner.login <<<"$REPO_JSON")
REPO=$(jq -r .name <<<"$REPO_JSON")

snapshot() { # $1 = PR number; prints the classify() input JSON
  local pr=$1
  local gql
  gql=$(gh api graphql -f query='
    query($o:String!,$r:String!,$n:Int!){
      repository(owner:$o,name:$r){ pullRequest(number:$n){
        state mergeStateStatus isDraft
        labels(first:30){ nodes { name } }
        autoMergeRequest { enabledAt }
        mergeQueueEntry { position state enqueuedAt }
        reviewThreads(first:100){ nodes { isResolved } }
        timelineItems(last:30, itemTypes:[REMOVED_FROM_MERGE_QUEUE_EVENT, PULL_REQUEST_COMMIT, HEAD_REF_FORCE_PUSHED_EVENT]){
          nodes {
            __typename
            ... on RemovedFromMergeQueueEvent { createdAt reason }
          } }
      } }
    }' -f o="$OWNER" -f r="$REPO" -F n="$pr" 2>/dev/null) || { echo '{"state":"ERR"}'; return; }
  # Standing Vercel reds are excluded: frequently red on main itself and not
  # in the queue's required set. Everything else red is reported.
  #
  # `gh pr checks` exits 1 when ANY check failed and 8 when checks are still
  # pending — BY DESIGN, and BOTH exits still carry the full stdout we need.
  # Piping that command straight into awk/grep/jq (as this used to) drags its
  # exit code through `set -o pipefail`: bash reports a pipeline's status as
  # the rightmost non-zero exit among its stages, so `gh`'s 1-on-fail outranks
  # every downstream command succeeding, which tripped the `|| failing='[]'`
  # fallback and wiped the collected names EXACTLY when checks failed —
  # FAILING could never be reported (DOR-1630). Fix: collect stdout first, in
  # its own command substitution, decide from that — never from `gh`'s exit
  # code alone.
  #
  # Empty stdout is NOT automatically a dead call: a PR with zero checks
  # configured also prints nothing, and `gh` still exits 0, 1, or 8 for that
  # case — its exit code tracks the checks bucket, not whether any checks
  # exist. Only empty stdout paired with an exit code OUTSIDE {0,1,8} means
  # the call itself never reached GitHub (auth failure, network error, rate
  # limit). Reporting that as a healthy zero-check PR would read as PENDING
  # forever, same shape of bug as the one above — so it returns the same
  # {"state":"ERR"} sentinel the GraphQL call above uses.
  local checks_raw rc
  rc=0
  checks_raw=$(gh pr checks "$pr" 2>/dev/null) || rc=$?
  local failing cancelled checks_reported
  if [ -z "$checks_raw" ]; then
    case "$rc" in
      0 | 1 | 8) failing='[]'; cancelled='[]'; checks_reported=0 ;; # a real zero-check PR
      *) echo '{"state":"ERR"}'; return ;;                          # the call itself failed
    esac
  else
    # awk, not grep, excludes Vercel: grep -v exits 1 on no-match (e.g. zero
    # non-Vercel failures), which would re-trip the same pipefail trap this
    # fix removes upstream. awk always exits 0 regardless of match count.
    failing=$(printf '%s\n' "$checks_raw" | awk -F'\t' '$2=="fail" && tolower($1) !~ /^vercel/ {print $1}' | jq -R . | jq -cs .)
    cancelled=$(printf '%s\n' "$checks_raw" | awk -F'\t' '$2=="cancel" && tolower($1) !~ /^vercel/ {print $1}' | jq -R . | jq -cs .)
    checks_reported=$(printf '%s\n' "$checks_raw" | wc -l | tr -d ' ')
  fi
  jq -c --argjson failing "$failing" --argjson cancelled "$cancelled" --argjson reported "${checks_reported:-0}" '
    .data.repository.pullRequest as $p
    | ($p.timelineItems.nodes // []) as $items
    | ([$items[] | select(.__typename == "RemovedFromMergeQueueEvent")]) as $removals
    # The last commit or force-push in the timeline is the last CHANGE; the
    # failed-checks ejections after it are the ones that re-ran the same code.
    | ([$items | to_entries[] | select(.value.__typename != "RemovedFromMergeQueueEvent") | .key] | max // -1) as $lastChange
    | {
      state: $p.state,
      mergeState: $p.mergeStateStatus,
      isDraft: ($p.isDraft // false),
      labels: [($p.labels.nodes // [])[] | .name],
      failing: $failing,
      cancelled: $cancelled,
      # Every unresolved thread, outdated ones included (isResolved == false).
      unresolvedThreads: ([($p.reviewThreads.nodes // [])[] | select(.isResolved | not)] | length),
      queued: ($p.mergeQueueEntry != null),
      queuePos: ($p.mergeQueueEntry.position // null),
      queueState: ($p.mergeQueueEntry.state // null),
      queuedMinutes: (try ((now - ($p.mergeQueueEntry.enqueuedAt | fromdateiso8601)) / 60 | floor)
                      catch null),
      autoMerge: ($p.autoMergeRequest != null),
      # only report an ejection observed while we were watching (see loop)
      lastEjectionAt: ($removals | map(.createdAt) | max // null),
      lastEjectionReason: ($removals | sort_by(.createdAt) | last.reason // null),
      failedEjectionsSinceChange: ([$items | to_entries[]
        | select(.key > $lastChange and .value.__typename == "RemovedFromMergeQueueEvent" and .value.reason == "failed_checks")]
        | length),
      # Every removal since the last change, whatever its reason, and the
      # reason of the latest one: a manual or timed-out removal turns
      # auto-merge off too, and must not be read as a clean green PR.
      removalsSinceChange: ([$items | to_entries[]
        | select(.key > $lastChange and .value.__typename == "RemovedFromMergeQueueEvent")] | length),
      lastRemovalReasonSinceChange: ([$items | to_entries[]
        | select(.key > $lastChange and .value.__typename == "RemovedFromMergeQueueEvent") | .value.reason]
        | last // null),
      checksReported: $reported
    }' <<<"$gql"
}

if [ -n "$PROBE" ]; then
  snap=$(snapshot "$PROBE")
  printf '%s\n' "$snap"
  # A probe that can only ever exit 0 hides the one outcome it exists to
  # surface: `gh` itself failing. Match the loop's own read of the sentinel.
  [ "$(jq -r .state <<<"$snap")" != "ERR" ] || exit 1
  exit 0
fi

# PROBE is empty here, so the usage guard above already proved PRS is
# non-empty — nothing further to check before starting the watch loop.

# A failing `gh` used to be retried in silence forever, so a logged-out or
# rate-limited watcher looked exactly like a quiet healthy one. After this
# many ERR cycles in a row it says WATCHER BLIND, once, and keeps trying. A
# watcher that will not live that long reports on its last cycle instead.
BLIND_AFTER=3
if [ "$ONCE" = 1 ]; then BLIND_AFTER=1; fi
if [ "$MAX_CYCLES" -gt 0 ] && [ "$MAX_CYCLES" -lt "$BLIND_AFTER" ]; then BLIND_AFTER=$MAX_CYCLES; fi

# Per-PR state in indexed arrays (macOS ships bash 3.2: no `declare -A`).
LAST=(); ERR_CYCLES=(); BASELINE_EJECTION=()
i=0
for pr in "${PRS[@]}"; do LAST[i]=""; ERR_CYCLES[i]=0; BASELINE_EJECTION[i]=""; i=$((i + 1)); done
cycle=0
while true; do
  cycle=$((cycle + 1))
  open=0
  action="" # "PR #n TOKEN" for every PR that entered a needs-action state
  i=-1
  for pr in "${PRS[@]}"; do
    i=$((i + 1))
    snap=$(snapshot "$pr")
    if [ "$(jq -r .state <<<"$snap")" = "ERR" ]; then
      open=1
      ERR_CYCLES[i]=$((ERR_CYCLES[i] + 1))
      if [ "${ERR_CYCLES[i]}" -eq "$BLIND_AFTER" ]; then
        blind="WATCHER BLIND(${ERR_CYCLES[i]} cycles)"
        report "$pr" " ->" "$blind"
        LAST[i]="WATCHER BLIND"
        if needs_action "$blind"; then action="${action:+$action, }PR #$pr $blind"; fi
      fi
      continue
    fi
    ERR_CYCLES[i]=0
    # Ejection detection: report only ejections newer than our first sight.
    ej_at=$(jq -r '.lastEjectionAt // ""' <<<"$snap")
    if [ -z "${BASELINE_EJECTION[i]}" ]; then BASELINE_EJECTION[i]="${ej_at:-none}"; fi
    ej_reason=null
    if [ -n "$ej_at" ] && [ "${BASELINE_EJECTION[i]}" != "$ej_at" ]; then
      ej_reason=$(jq '.lastEjectionReason' <<<"$snap")
      BASELINE_EJECTION[i]="$ej_at"
    fi
    # UNKNOWN mergeability is computed async — retry, never classify on it.
    ms=$(jq -r .mergeState <<<"$snap")
    if [ "$ms" = "UNKNOWN" ] && [ "$(jq -r .state <<<"$snap")" = "OPEN" ]; then
      open=1; continue
    fi
    cur=$(jq -c --argjson ej "$ej_reason" '. + {ejectionReason: $ej}' <<<"$snap" | classify)
    prev="${LAST[i]}"
    if [ "$cur" != "$prev" ]; then
      case "$cur" in
        PENDING|QUEUED*)
          case "$prev" in
            FAILING*|CANCELLED*|CONFLICTING|STALLED_IN_QUEUE*|STUCK_UNMERGEABLE|"WATCHER BLIND") report "$pr" " RECOVERED ->" "$cur" ;;
            "") : ;; # first sight of a healthy PR: stay quiet
            *) report "$pr" " ->" "$cur" ;;
          esac ;;
        *) report "$pr" " ->" "$cur" ;;
      esac
      if needs_action "$cur"; then action="${action:+$action, }PR #$pr $cur"; fi
      LAST[i]=$cur
    fi
    case "$cur" in MERGED|CLOSED) : ;; *) open=1 ;; esac
  done
  if [ "$EXIT_ON_ACTION" = 1 ] && [ -n "$action" ]; then
    echo "NEEDS ACTION: $action. Act on each line above, then re-launch the watcher for any PR still open."
    exit 10
  fi
  [ "$open" = 0 ] && { echo "ALL WATCHED PRS SETTLED"; exit 0; }
  [ "$ONCE" = 1 ] && exit 0
  if [ "$MAX_CYCLES" -gt 0 ] && [ "$cycle" -ge "$MAX_CYCLES" ]; then
    echo "WATCHER EXPIRED after $cycle cycles — PRs still open; check them directly"
    exit 3
  fi
  # jitter so several watchers on one machine don't fire in lockstep
  sleep $((INTERVAL + RANDOM % 15))
done
