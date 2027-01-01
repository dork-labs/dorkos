#!/usr/bin/env bash
# pr-sweep-watch.sh — has the hourly check of open pull requests stopped?
#
#   scripts/pr-sweep-watch.sh mark on|off
#   scripts/pr-sweep-watch.sh check
#   scripts/pr-sweep-watch.sh decide <state.json> <now> [<open-issue>]
#
# An agent checks the open pull requests every hour and gets stuck ones moving.
# It runs outside GitHub, so nothing here fails when it stops: from Dec 31 to
# Jan 1 no check finished for 35 hours and nobody was told.
#
#   mark:   run by the sweep itself at the end of each finished check (`on`), and
#           when the sweep ends or is paused on purpose (`off`). Writes
#           {"state": "on"|"off", "checked_at": "<time>"} to FILE on the
#           ci-steward-data branch with the caller's own gh login.
#   check:  run by ci-main-red-alarm.yml, which GitHub starts from many events
#           and a timer. Keeps at most one open issue, labelled LABEL: opens it,
#           assigned to the owner, when the sweep is on and its last finished
#           check is LIMIT_MIN minutes old or more; closes it once a check
#           finishes or the sweep is off. It never comments in between.
#   decide: the rule behind `check`, one line: OPEN <checked_at>,
#           CLOSE <issue> <checked|off>, or QUIET <fresh|noted|off>.
#
# On a quiet night GitHub may start the alarm hours late, and the issue then
# comes that much later.
#
# The issue is public: it holds the time of the last check and nothing else.
# A missing or unreadable state is an error, never an all-clear.
#
# GH overrides the gh binary, REPO the repository ($GITHUB_REPOSITORY, then
# dork-labs/dorkos), NOW the clock; OWNER_GITHUB_LOGIN is the assignee.
# Exit codes: 0 done; 2 usage, an unreadable state, or a failed GitHub call.
# Fixtures: scripts/test-pr-sweep-watch.sh.
set -uo pipefail

GH=${GH:-gh}
REPO=${REPO:-${GITHUB_REPOSITORY:-dork-labs/dorkos}}
BRANCH=ci-steward-data
FILE=pr-sweep.json
LABEL=pr-sweep-stopped
TITLE='The pull request sweep has stopped'
BOT='github-actions[bot]'
LIMIT_MIN=180
ISO='^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$'

usage() {
  sed -n '4,6p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
  exit 2
}
err() {
  echo "pr-sweep-watch: $*" >&2
  exit 2
}
now() {
  local t=${NOW:-$(date -u +%Y-%m-%dT%H:%M:%SZ)}
  [[ "$t" =~ $ISO ]] || err "bad NOW: $t"
  echo "$t"
}

decide() {
  jq -er --arg now "$2" --arg i "${3:-}" --arg iso "$ISO" --argjson limit "$LIMIT_MIN" '
    if type != "object" or (.state != "on" and .state != "off")
      or (.checked_at | type) != "string" or (.checked_at | test($iso) | not) then error("unreadable state")
    else ((($now | fromdateiso8601) - (.checked_at | fromdateiso8601)) / 60) as $age
      # Ten minutes of clock drift is fine; a later time would hide a stop.
      | if $age < -10 then error("the last check is in the future")
        elif .state == "off" then (if $i == "" then "QUIET off" else "CLOSE \($i) off" end)
        elif $age >= $limit then (if $i == "" then "OPEN \(.checked_at)" else "QUIET noted" end)
        elif $i == "" then "QUIET fresh" else "CLOSE \($i) checked" end
    end' "$1"
}

mark() {
  local state=$1 at body sha try who args
  at=$(now) || exit 2
  body=$(jq -n --arg s "$state" --arg t "$at" '{state: $s, checked_at: $t}' | base64 | tr -d '\n')
  for try in 1 2 3 4; do
    # No file yet: no sha, and the write creates it. The collector pushes to
    # this branch too, so a lost race reads the sha again.
    sha=$("$GH" api "repos/$REPO/contents/$FILE?ref=$BRANCH" --jq .sha 2>/dev/null)
    [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || sha=
    args=(-f branch="$BRANCH" -f message="pr-sweep: $state at $at" -f content="$body")
    [ -z "$sha" ] || args+=(-f sha="$sha")
    for who in author committer; do
      args+=(-f "${who}[name]=ci-steward" -f "${who}[email]=ci-steward@users.noreply.github.com")
    done
    if "$GH" api --method PUT "repos/$REPO/contents/$FILE" "${args[@]}" >/dev/null; then
      echo "pr-sweep: $state at $at"
      return 0
    fi
    sleep "$((try * ${BACKOFF:-2}))"
  done
  err "could not write $FILE to $BRANCH"
}

check() {
  local t state issue line verb a b body n args
  t=$(now) || exit 2
  state=$("$GH" api -H 'Accept: application/vnd.github.raw+json' "repos/$REPO/contents/$FILE?ref=$BRANCH") ||
    err "could not read $FILE on $BRANCH"
  issue=$("$GH" api "repos/$REPO/issues?state=open&labels=$LABEL&per_page=100" \
    --jq "[.[] | select(.pull_request == null and .user.login == \"$BOT\" and .title == \"$TITLE\") | .number] | min // empty") ||
    err "could not list the open $LABEL issues"
  line=$(decide /dev/stdin "$t" "$issue" <<<"$state") || err "could not decide"
  echo "pr-sweep: $line"
  read -r verb a b <<<"$line"
  case "$verb" in
    OPEN)
      "$GH" api "repos/$REPO/labels/$LABEL" >/dev/null 2>&1 ||
        "$GH" api --method POST "repos/$REPO/labels" -f name="$LABEL" -f color=d93f0b \
          -f description='No hourly check of open pull requests has finished lately' >/dev/null 2>&1 || true
      body="The hourly check of open pull requests has not finished since $a.

Until it runs again, a pull request that gets stuck may stay stuck. This issue closes by itself when a check finishes, or when the sweep is turned off."
      args=(-f title="$TITLE" -f body="$body" -f "labels[]=$LABEL")
      n=
      if [[ "${OWNER_GITHUB_LOGIN:-}" =~ ^[A-Za-z0-9-]{1,39}$ ]]; then
        n=$("$GH" api --method POST "repos/$REPO/issues" "${args[@]}" -f "assignees[]=$OWNER_GITHUB_LOGIN" --jq .number) || n=
      else
        echo "::warning::OWNER_GITHUB_LOGIN is empty or not a GitHub login; the issue has no assignee" >&2
      fi
      # An assignee GitHub refuses must not lose the notice.
      [ -n "$n" ] || n=$("$GH" api --method POST "repos/$REPO/issues" "${args[@]}" --jq .number) ||
        err "could not open the issue"
      echo "Opened #$n."
      ;;
    CLOSE)
      if [ "$b" = off ]; then body='The sweep is turned off.'; else body='A check has finished again.'; fi
      "$GH" api --method POST "repos/$REPO/issues/$a/comments" -f body="$body" >/dev/null || err "could not comment on #$a"
      "$GH" api --method PATCH "repos/$REPO/issues/$a" -f state=closed -f state_reason=completed >/dev/null ||
        err "could not close #$a"
      echo "Closed #$a."
      ;;
  esac
}

case "${1:-}" in
  mark) [ $# -eq 2 ] && [[ "$2" =~ ^(on|off)$ ]] || usage; mark "$2" ;;
  check) [ $# -eq 1 ] || usage; check ;;
  decide) [ $# -ge 3 ] && [ $# -le 4 ] || usage; decide "$2" "$3" "${4:-}" || err "could not decide" ;;
  *) usage ;;
esac
