#!/usr/bin/env bash
# red-budget.sh — has main spent its red budget for the trailing 24 hours?
#
#   scripts/red-budget.sh decide <facts.json>
#   scripts/red-budget.sh act
#
# DOR-5579 (plan-thin-gates, guardrail 1). Run by .github/workflows/red-budget.yml
# every 30 minutes. It reads the main-red issues that scripts/main-red-alarm.sh
# keeps (one per workflow per red stretch, opened by github-actions[bot]) and
# measures main over the 24 hours before now:
#
#   share    the union of every red interval, so two workflows red at the same
#            time count once, as a share of the 24 hours;
#   escapes  the red stretches of that union that began in the window (a break
#            that turns two workflows red at once is one escape);
#   longest  the longest stretch of that union touching the window, in minutes,
#            measured from its real start, even when that is before the window.
#
# A red interval runs from the issue's marker `since` (its first red run; the
# issue's creation time when the marker is gone) to its close time, or to now
# while it is open. Only issues opened by the bot with a "main is red: " title
# count, except "main is red: check-evals" (titled "main is red: Evals" before the
# workflow was renamed): the nightly evals run guards no merge, and
# its red stretch lasts until the next night, so it would breach every time.
#
# The budget is breached when share > 25%, escapes > 6, or longest > 240. A
# breach holds for 24 hours from the newest breached poll: while it holds, the
# merge queue is meant to run the affected test and browser suites on the
# combined tree again. The queue does not read this yet; this script keeps one
# open red-budget issue for the hold, with `until` in its body marker
# (`<!-- red-budget until=... -->`).
#
# `decide` prints one line, share in percent with one decimal and longest in
# minutes; <over> is a comma list of share, escapes and longest:
#   OPEN <until> <share> <escapes> <longest> <over>
#                    breached, no hold issue: open one;
#   EXTEND <issue> <until> <share> <escapes> <longest> <over>
#                    breached, hold issue open: move its until to <until>;
#   HOLD <issue> <until> <share> <escapes> <longest>
#                    within budget, but the hold runs until <until>;
#   CLEAR <issue> <share> <escapes> <longest>
#                    within budget and the hold is over: comment and close;
#   WITHIN <share> <escapes> <longest>
#                    within budget, no hold: nothing to do.
#
# facts.json: {now, issues: [{number, title, user, state, created, closed,
#              body}] (main-red issues, any order), hold: null | {number, until}}
#
# `act` gathers the facts with `gh` (open main-red issues, and those closed
# since 24 hours ago), decides, writes the red-budget issue, and adds the
# numbers to the job summary when GITHUB_STEP_SUMMARY is set. Text it writes
# holds only numbers, times and issue numbers. NOW overrides the clock, GH the
# gh binary, REPO the repository ($GITHUB_REPOSITORY, then dork-labs/dorkos).
#
# Exit codes: 0 done; 2 usage, unreadable input, or a failed GitHub call.
# Fixtures: scripts/test-red-budget.sh.
set -uo pipefail

GH=${GH:-gh}
REPO=${REPO:-${GITHUB_REPOSITORY:-dork-labs/dorkos}}
LABEL=red-budget
SOURCE_LABEL=main-red
BOT='github-actions[bot]'
TITLE="main's red budget is breached"
WINDOW=86400
MAX_SHARE_PCT=25
MAX_ESCAPES=6
MAX_LONGEST_MIN=240

usage() {
  sed -n '4,5p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
  exit 2
}
err() {
  echo "red-budget: $*" >&2
  exit 2
}

ISO='^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$'

decide_json() {
  jq -r --arg iso "$ISO" --arg bot "$BOT" --argjson win "$WINDOW" \
    --argjson share "$MAX_SHARE_PCT" --argjson esc "$MAX_ESCAPES" --argjson long "$MAX_LONGEST_MIN" '
    def t: fromdateiso8601;
    def iso: test($iso);
    if (.now | type) != "string" or (.now | iso | not) then error("bad now") else . end
    | (.now | t) as $now
    | .hold as $h
    | ($now - $win) as $from
    # One interval per issue the alarm opened: [since, close or now].
    | [ .issues[]?
        | select(type == "object" and .user == $bot and (.title | type) == "string"
            and (.title | startswith("main is red: ")) and .title != "main is red: Evals" and .title != "main is red: check-evals" and (.created | type) == "string" and (.created | iso))
        | ((.body // "") | capture("<!-- main-red-alarm since=(?<s>[0-9TZ:-]{20}) ") // {}) as $m
        | {s: (if ($m.s // "" | iso) then $m.s else .created end | t),
           e: (if .state == "closed" then (if (.closed // "" | iso) then (.closed | t) else null end) else $now end)}
        | select(.e != null)
        | .e = ([.e, $now] | min)
        | select(.e > .s and .e > $from and .s < $now) ]
    | sort_by(.s)
    # Their union, as stretches.
    | reduce .[] as $i ([];
        if length > 0 and $i.s <= .[-1].e then .[-1].e = ([.[-1].e, $i.e] | max) else . + [$i] end)
    | . as $u
    | ([$u[] | ([.e, $now] | min) - ([.s, $from] | max)] | add // 0) as $red
    | ([$u[] | select(.s >= $from)] | length) as $escapes
    | ([$u[] | .e - .s] | max // 0 | ./60 | floor) as $longest
    | (($red * 1000 / $win | floor) / 10) as $pct
    | ([ (if $red * 100 > $share * $win then "share" else empty end),
         (if $escapes > $esc then "escapes" else empty end),
         (if $longest > $long then "longest" else empty end) ] | join(",")) as $over
    | "\($pct) \($escapes) \($longest)" as $nums
    | ($now + $win | todateiso8601) as $until
    | if $over != "" then
        (if $h == null then "OPEN \($until) \($nums) \($over)" else "EXTEND \($h.number) \($until) \($nums) \($over)" end)
      elif $h == null then "WITHIN \($nums)"
      elif ($h.until | type) == "string" and ($h.until | iso) and ($h.until | t) > $now then "HOLD \($h.number) \($h.until) \($nums)"
      else "CLEAR \($h.number) \($nums)" end' "$1"
}

decide() {
  local f=$1
  jq -e 'type == "object" and (.issues | type) == "array"' "$f" >/dev/null 2>&1 || err "unreadable facts: $f"
  decide_json "$f" || err "could not decide"
}

ensure_label() {
  "$GH" api "repos/$REPO/labels/$LABEL" >/dev/null 2>&1 && return 0
  "$GH" api --method POST "repos/$REPO/labels" -f name="$LABEL" -f color=d93f0b \
    -f description="Main spent its red budget: the queue runs affected tests again (DOR-5579)" >/dev/null 2>&1 || true
}

marker() { printf '<!-- red-budget until=%s -->' "$1"; }

# The issue body for a hold until $1 with numbers $2 $3 $4 over $5.
hold_body() {
  printf '%s
Main spent its red budget for the 24 hours before %s, so the merge queue is to run the affected test and browser suites on the combined tree again until %s.

- Red share: %s%% (budget 25%%)
- Red stretches begun in the window: %s (budget 6)
- Longest stretch: %s min (budget 240)
- Over: %s

The red-budget check (red-budget.yml, DOR-5579) keeps this issue: it measures the main-red issues every 30 minutes, moves the end of the hold 24 hours on while the budget stays breached, and closes this once it is within budget and the hold is over.' \
    "$(marker "$1")" "$NOW_" "$1" "$2" "$3" "$4" "$5"
}

summary() {
  [ -n "${GITHUB_STEP_SUMMARY:-}" ] || return 0
  printf '### Red budget\n\n%s\n\nShare %s%% (budget 25%%), %s stretches begun (budget 6), longest %s min (budget 240), over the 24 hours before %s.\n' \
    "$1" "$2" "$3" "$4" "$NOW_" >>"$GITHUB_STEP_SUMMARY"
}

list_issues() { # state [since]
  local q="repos/$REPO/issues?state=$1&labels=$SOURCE_LABEL&per_page=100"
  [ -n "${2:-}" ] && q+="&since=$2"
  "$GH" api --paginate "$q" --jq '[.[] | select(.pull_request == null)
    | {number, title, user: .user.login, state, created: .created_at, closed: .closed_at, body}]'
}

act() {
  local open closed holds hold facts line verb a b c d e f2 n
  NOW_=${NOW:-$(date -u +%Y-%m-%dT%H:%M:%SZ)}
  [[ "$NOW_" =~ $ISO ]] || err "bad NOW: $NOW_"
  local from
  from=$(jq -rn --arg n "$NOW_" --argjson w "$WINDOW" '$n | fromdateiso8601 - $w | todateiso8601')
  open=$(list_issues open) || err "could not list the open $SOURCE_LABEL issues"
  closed=$(list_issues closed "$from") || err "could not list the closed $SOURCE_LABEL issues"
  holds=$("$GH" api --paginate "repos/$REPO/issues?state=open&labels=$LABEL&per_page=100" \
    --jq "[.[] | select(.pull_request == null and .user.login == \"$BOT\" and .title == \"$TITLE\") | {number, body}]") ||
    err "could not list the open $LABEL issues"
  # The oldest open hold issue, with its marker's until (null when it is gone).
  hold=$(jq -s -c '(add // []) | sort_by(.number) | first
    | if . == null then null else
        {number, body: (.body // ""),
         until: ((.body // "") | capture("<!-- red-budget until=(?<u>[0-9TZ:-]{20}) -->").u? // null)} end' <<<"$holds") ||
    err "unreadable issue list"
  # --paginate prints one array per page; a closed issue updated twice is read once.
  facts=$(jq -n --arg now "$NOW_" --argjson h "$hold" \
    --slurpfile o <(printf '%s\n' "$open") --slurpfile c <(printf '%s\n' "$closed") \
    '{now: $now, issues: ((($o | add) // []) + (($c | add) // []) | unique_by(.number)),
      hold: (if $h == null then null else $h | del(.body) end)}') || err "unreadable issue list"
  line=$(decide_json /dev/stdin <<<"$facts") || err "could not decide"
  echo "red-budget: $line"
  read -r verb a b c d e f2 <<<"$line"
  case "$verb" in
    OPEN)
      summary "BREACHED ($e): the hold runs until $a." "$b" "$c" "$d"
      ensure_label
      n=$("$GH" api --method POST "repos/$REPO/issues" -f title="$TITLE" -f body="$(hold_body "$a" "$b" "$c" "$d" "$e")" \
        -f "labels[]=$LABEL" --jq .number) || err "could not open the $LABEL issue"
      echo "red-budget: opened #$n"
      ;;
    EXTEND)
      summary "BREACHED ($f2): the hold runs until $b." "$c" "$d" "$e"
      "$GH" api --method PATCH "repos/$REPO/issues/$a" -f body="$(hold_body "$b" "$c" "$d" "$e" "$f2")" >/dev/null ||
        err "could not update #$a"
      ;;
    HOLD)
      summary "Within budget; the hold from #$a runs until $b." "$c" "$d" "$e"
      ;;
    CLEAR)
      summary "Within budget; the hold from #$a is over." "$b" "$c" "$d"
      "$GH" api --method POST "repos/$REPO/issues/$a/comments" \
        -f body="Within budget and the hold is over: red share $b%, $c stretches begun, longest $d min, over the 24 hours before $NOW_." \
        >/dev/null || err "could not comment on #$a"
      "$GH" api --method PATCH "repos/$REPO/issues/$a" -f state=closed -f state_reason=completed >/dev/null ||
        err "could not close #$a"
      ;;
    WITHIN)
      summary 'Within budget.' "$a" "$b" "$c"
      ;;
    *) err "unexpected decision" ;;
  esac
}

case "${1:-}" in
  decide) [ $# -eq 2 ] || usage; decide "$2" ;;
  act) [ $# -eq 1 ] || usage; act ;;
  *) usage ;;
esac
