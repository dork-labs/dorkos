#!/usr/bin/env bash
# main-red-alarm.sh — is a workflow red on main, and has someone been told?
#
#   scripts/main-red-alarm.sh decide <facts.json>
#   scripts/main-red-alarm.sh act
#
# DOR-5579 (plan-thin-gates step 2). The red-main alarm, run by
# .github/workflows/main-red-alarm.yml when a push run (or, for Evals, a scheduled run) of a workflow in
# WORKFLOWS completes on main and every 30 minutes. It replaces the laptop
# alarm, whose DorkOS schedule never ran (main's full browser run was red from
# Nov 26 to Nov 29 while 94 PRs merged, and nobody was told).
#
# One open issue per workflow per red stretch, labelled main-red, titled
# "main is red: <workflow>", and assigned to ASSIGNEE at its first still-red
# comment (60 minutes), so a flake that clears in minutes notifies nobody. Its state lives in the issue
# itself: an HTML-comment marker in the body holds when the stretch began, its
# first red commit, and when the last still-red comment went out. No other
# state. The closed issues are the record of red time (the red-budget check
# reads their open and close times), so RED opens one at once.
#
# `decide` reads one workflow's facts and prints one line:
#   RED <sha> <run-id> <since> <minutes> <newest-run-id> <found|window-start>
#                    open an issue: <sha> is the first red commit of the
#                    stretch, <run-id> its run, <since> that run's creation
#                    time; window-start when no green run is in the window,
#                    so the stretch began at <since> or earlier;
#   STILL-RED <issue> <minutes> <newest-run-id>
#                    comment: red for 60 minutes and never said, or the last
#                    still-red comment is 2 hours old;
#   RESTORED <issue> <minutes> <green-run-id>
#                    comment with the minutes red and close: a green push run
#                    newer than the stretch's start (the newest completed run
#                    is green, or main went green and red again in between,
#                    in which case `act` then opens a new issue);
#   QUIET <green|red-noted|pending|no-runs>
#                    nothing to do.
#
# A run's state is its latest attempt's: failure, timed_out and
# startup_failure are red, success is green. A cancelled, skipped or other
# run is neither and is passed over (a rolling run is often cancelled by the
# next merge). A first attempt still in flight is passed over too; a re-run in
# flight at the head holds everything (QUIET pending) until it finishes.
#
# facts.json: {workflow, now, runs: [{id, sha, status, conclusion, attempt,
#              created, updated}] (push runs of the workflow on main, or
#              the runs of its named event, any order),
#              issue: null | {number, since, sha, notified}}
#
# `act` gathers the facts of every workflow in WORKFLOWS with `gh`, decides,
# and writes: the label (once, if missing), issues, comments, body markers and
# closes. Text it writes holds only the workflow name, commit SHAs, run and
# commit links built here, a PR number, times and minutes: never a log line or
# anything a PR author wrote (the repository is public). NOW overrides the
# clock, GH the gh binary, REPO the repository ($GITHUB_REPOSITORY, then
# dork-labs/dorkos), ASSIGNEE the assignee (doriancollier).
#
# Exit codes: 0 done; 2 usage, unreadable input, or a failed GitHub call (act
# still tries every workflow first).
# Fixtures: scripts/test-main-red-alarm.sh.
set -uo pipefail

GH=${GH:-gh}
REPO=${REPO:-${GITHUB_REPOSITORY:-dork-labs/dorkos}}
ASSIGNEE=${ASSIGNEE:-doriancollier}
LABEL=main-red
BOT='github-actions[bot]'
STILL_RED_FIRST=60
STILL_RED_EVERY=120

# Workflow name|file[|event]. The names must match main-red-alarm.yml's
# `workflow_run.workflows:` (scripts/test-main-red-alarm.sh checks): the
# workflows behind main's required checks that run on push to main, and the
# nightly Evals run, which runs on main only by schedule (red from Nov 29 to
# Dec 7 with nobody told). The event is push unless named.
WORKFLOWS='browser-test|browser-test.yml
test|test.yml
lint|lint.yml
credential-free-build|credential-free-build.yml
db-check|db-check.yml
docs-openapi-check|docs-openapi-check.yml
scripts-test|scripts-test.yml
Codex binary (macOS)|codex-binary-macos.yml
Evals|evals.yml|schedule'

usage() {
  sed -n '4,5p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
  exit 2
}
err() {
  echo "main-red-alarm: $*" >&2
  exit 2
}

ISO='^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$'

decide_json() {
  jq -r --arg iso "$ISO" --argjson first "$STILL_RED_FIRST" --argjson every "$STILL_RED_EVERY" '
    def mins($a; $b): ((($b | fromdateiso8601) - ($a | fromdateiso8601)) / 60 | floor | if . < 0 then 0 else . end);
    def red: .conclusion == "failure" or .conclusion == "timed_out" or .conclusion == "startup_failure";
    .now as $now
    | .issue as $i
    | [ .runs[]?
        | select((.id | type) == "number" and (.sha | type) == "string" and (.sha | test("^[0-9a-f]{40}$"))
            and (.created | type) == "string" and (.created | test($iso)))
        | if .status != "completed" then (if (.attempt // 1) >= 2 then . + {s: "pending"} else empty end)
          elif red then . + {s: "red"}
          elif .conclusion == "success" then . + {s: "green", updated: (if (.updated // "" | test($iso)) then .updated else .created end)}
          else empty end ]
    | sort_by(.created, .id) | reverse as $d
    | ($d | map(select(.s != "pending"))) as $c
    | ($d | first) as $h
    | if ($now | type) != "string" or ($now | test($iso) | not) then error("bad now")
      elif $h == null then "QUIET no-runs"
      elif $h.s == "pending" then "QUIET pending"
      elif $i != null then
        ([$c[] | select(.s == "green" and .created >= $i.since)] | last) as $g
        | if $g != null then "RESTORED \($i.number) \(mins($i.since; $g.updated)) \($g.id)"
          elif $h.s == "green" then "RESTORED \($i.number) \(mins($i.since; $h.updated)) \($h.id)"
          else mins($i.since; $now) as $m
            | if $m >= $first and ($i.notified == null or mins($i.notified; $now) >= $every)
              then "STILL-RED \($i.number) \($m) \($h.id)"
              else "QUIET red-noted" end
          end
      elif $h.s == "green" then "QUIET green"
      else
        ($c | map(.s) | index("green")) as $gi
        | ($c[:($gi // ($c | length))] | last) as $f
        | "RED \($f.sha) \($f.id) \($f.created) \(mins($f.created; $now)) \($h.id) \(if $gi == null then "window-start" else "found" end)"
      end' "$1"
}

decide() {
  local f=$1
  jq -e 'type == "object" and (.runs | type) == "array"' "$f" >/dev/null 2>&1 || err "unreadable facts: $f"
  decide_json "$f" || err "could not decide"
}

ensure_label() {
  "$GH" api "repos/$REPO/labels/$LABEL" >/dev/null 2>&1 && return 0
  "$GH" api --method POST "repos/$REPO/labels" -f name="$LABEL" -f color=b60205 \
    -f description="A push-to-main workflow is red (main-red-alarm, DOR-5579)" >/dev/null 2>&1 || true
}

run_url() { printf 'https://github.com/%s/actions/runs/%s' "$REPO" "$1"; }

# The marker line, from its three values.
marker() { printf '<!-- main-red-alarm since=%s sha=%s notified=%s -->' "$1" "$2" "$3"; }

# One workflow: gather, decide, write. Prints what it did.
one() {
  local wf=$1 file=$2 issues=$3 now=$4 ev=${5:-push} title runs issue facts line verb a b c d e f2 body pr n
  title="main is red: $wf"
  runs=$("$GH" api "repos/$REPO/actions/workflows/$file/runs?branch=main&event=$ev&per_page=100" \
    --jq '[.workflow_runs[] | {id, sha: .head_sha, status, conclusion, attempt: .run_attempt, created: .created_at, updated: .updated_at}]') ||
    { echo "$wf: could not read its $ev runs" >&2; return 1; }
  # The oldest open issue with this exact title that this workflow opened; its
  # marker, or its creation time when the marker is gone.
  issue=$(jq -c --arg t "$title" --arg iso "$ISO" '
    [.[] | select(.title == $t)] | sort_by(.number) | first
    | if . == null then null else
        ((.body // "") | capture("<!-- main-red-alarm since=(?<since>[0-9TZ:-]{20}) sha=(?<sha>[0-9a-f]{40}|unknown) notified=(?<notified>[0-9TZ:-]{20}|none) -->") // {}) as $m
        | {number, body: (.body // ""),
           since: (if ($m.since // "" | test($iso)) then $m.since else .created end),
           sha: ($m.sha // "unknown"),
           notified: (if ($m.notified // "" | test($iso)) then $m.notified else null end)}
      end' <<<"$issues")
  local pass
  for pass in 1 2; do
    facts=$(jq -n --arg wf "$wf" --arg now "$now" --argjson runs "$runs" --argjson i "$issue" \
      '{workflow: $wf, now: $now, runs: $runs, issue: (if $i == null then null else $i | del(.body) end)}')
    line=$(decide_json /dev/stdin <<<"$facts") || { echo "$wf: could not decide" >&2; return 1; }
    echo "$wf: $line"
    read -r verb a b c d e f2 <<<"$line"
    case "$verb" in
      RED)
        pr=$("$GH" api "repos/$REPO/commits/$a/pulls" \
          --jq '[.[] | select(.merged_at != null)] | first | .number // empty' 2>/dev/null) || pr=
        [[ "$pr" =~ ^[1-9][0-9]*$ ]] || pr=
        body="$(marker "$c" "$a" none)
\`$wf\` is red on main: its newest completed $ev run failed.

- First red commit: [\`${a:0:7}\`](https://github.com/$REPO/commit/$a)
- First red run: $(run_url "$b")"
        [ "$e" = "$b" ] || body+="
- Newest red run: $(run_url "$e")"
        body+="
- Merged PR at that commit: $([ -n "$pr" ] && echo "#$pr" || echo 'none found')
- Red since: $c ($d min)"
        [ "$f2" = window-start ] && body+=", or earlier: no green $ev run is in the 100 newest"
        body+="

The red-main alarm (main-red-alarm.yml, DOR-5579) opened this. It comments after 60 minutes red, then at most every 2 hours, and closes this once the newest completed $ev run of \`$wf\` on main is green. The failing jobs, and the bisect's answer for a rolling run, are on the after-merge-failure issues."
        # No assignee yet: after-merge-alert has told the author, and most red
        # runs on main are flakes that auto-revert's re-run clears in minutes.
        # ASSIGNEE is added at the first still-red comment.
        n=$("$GH" api --method POST "repos/$REPO/issues" -f title="$title" -f body="$body" \
          -f "labels[]=$LABEL" --jq .number) || { echo "$wf: could not open an issue" >&2; return 1; }
        echo "$wf: opened #$n"
        ;;
      STILL-RED)
        # The marker records this comment's time; a body without one gets one.
        body=$(jq -r --arg m "$(marker "$(jq -r .since <<<"$issue")" "$(jq -r .sha <<<"$issue")" "$now")" '
          .body as $b | ($b | test("<!-- main-red-alarm [^>]*-->"))
          | if . then $b | sub("<!-- main-red-alarm [^>]*-->"; $m) else $m + "\n" + $b end' <<<"$issue")
        "$GH" api --method PATCH "repos/$REPO/issues/$a" -f body="$body" >/dev/null ||
          { echo "$wf: could not update #$a" >&2; return 1; }
        "$GH" api --method POST "repos/$REPO/issues/$a/comments" \
          -f body="\`$wf\` is still red on main after $b min. Newest red run: $(run_url "$c")" >/dev/null ||
          { echo "$wf: could not comment on #$a" >&2; return 1; }
        # Red this long is a person's problem. An assignee GitHub refuses must
        # not lose the comment above, so this is best effort.
        "$GH" api --method POST "repos/$REPO/issues/$a/assignees" -f "assignees[]=$ASSIGNEE" >/dev/null ||
          echo "$wf: could not assign #$a" >&2
        ;;
      RESTORED)
        "$GH" api --method POST "repos/$REPO/issues/$a/comments" \
          -f body="\`$wf\` is green on main again after $b min red: $(run_url "$c")" >/dev/null ||
          { echo "$wf: could not comment on #$a" >&2; return 1; }
        "$GH" api --method PATCH "repos/$REPO/issues/$a" -f state=closed -f state_reason=completed >/dev/null ||
          { echo "$wf: could not close #$a" >&2; return 1; }
        # Main may have gone red again since that green run: decide once more
        # with no issue open.
        if [ "$pass" = 1 ]; then
          issue=null
          continue
        fi
        ;;
    esac
    return 0
  done
}

act() {
  local now issues wf file ev rc=0
  now=${NOW:-$(date -u +%Y-%m-%dT%H:%M:%SZ)}
  [[ "$now" =~ $ISO ]] || err "bad NOW: $now"
  ensure_label
  issues=$("$GH" api --paginate "repos/$REPO/issues?state=open&labels=$LABEL&per_page=100" \
    --jq "[.[] | select(.pull_request == null and .user.login == \"$BOT\") | {number, title, body, created: .created_at}]") ||
    err "could not list the open $LABEL issues"
  # --paginate prints one array per page.
  issues=$(jq -s 'add // []' <<<"$issues") || err "unreadable issue list"
  while IFS='|' read -r wf file ev; do
    [ -n "$wf" ] || continue
    one "$wf" "$file" "$issues" "$now" "${ev:-push}" || rc=2
  done <<<"$WORKFLOWS"
  return "$rc"
}

case "${1:-}" in
  decide) [ $# -eq 2 ] || usage; decide "$2" ;;
  act) [ $# -eq 1 ] || usage; act ;;
  *) usage ;;
esac
