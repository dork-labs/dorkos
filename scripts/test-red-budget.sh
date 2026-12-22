#!/usr/bin/env bash
# Fixture suite for scripts/red-budget.sh (DOR-5579). `decide` is pure and is
# pinned case by case; `act` runs against a stub `gh` on PATH that answers from
# fixture files and logs every write call, so its exact writes are pinned too.
# Needs bash and jq.
#
#   bash scripts/test-red-budget.sh
set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SCRIPT=$repo_root/scripts/red-budget.sh
WORKFLOW=$repo_root/.github/workflows/red-budget.yml
tmp=$(mktemp -d -t red-budget-test.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
pass=0
fail=0
check() {
  if [ "$2" = "$3" ]; then
    pass=$((pass + 1))
  else
    fail=$((fail + 1))
    printf 'FAIL  %s\n        expected: %s\n        actual:   %s\n' "$1" "$2" "$3" >&2
  fi
}
NOW=2026-11-27T12:00:00Z
UNTIL=2026-11-28T12:00:00Z
BOT='github-actions[bot]'
HOLD_TITLE="main's red budget is breached"

# --- decide ---
# Issues are added with i; d builds the facts (with HOLD, or none) and decides.
ISSUES='[]'
HOLD=null
i() { # number since closed|open [title] [user] [marker: yes|no] [created]
  ISSUES=$(jq --argjson n "$1" --arg s "$2" --arg c "$3" --arg t "${4:-main is red: test}" --arg u "${5:-$BOT}" \
    --arg m "${6:-yes}" --arg cr "${7:-$2}" \
    '. + [{number: $n, title: $t, user: $u, state: (if $c == "open" then "open" else "closed" end),
      created: $cr, closed: (if $c == "open" then null else $c end),
      body: (if $m == "yes" then "<!-- main-red-alarm since=\($s) sha=\("0" * 40) notified=none -->\ntext" else "text" end)}]' <<<"$ISSUES")
}
d() {
  jq -n --arg now "${2:-$NOW}" --argjson is "$ISSUES" --argjson h "$HOLD" \
    '{now: $now, issues: $is, hold: $h}' | jq "${1:-.}" >"$tmp/f.json"
  out=$("$SCRIPT" decide "$tmp/f.json" 2>&1)
}
fresh() {
  ISSUES='[]'
  HOLD=null
}

fresh
d
check 'no main-red issues: within budget' 'WITHIN 0 0 0' "$out"
i 1 2026-11-27T08:00:00Z 2026-11-27T09:00:00Z
d
check 'one hour red: 4.1%, one stretch, 60 min' 'WITHIN 4.1 1 60' "$out"
i 2 2026-11-27T08:30:00Z 2026-11-27T09:30:00Z 'main is red: browser-test'
d
check 'two workflows overlapping count once: 08:00-09:30' 'WITHIN 6.2 1 90' "$out"
i 3 2026-11-27T09:30:00Z 2026-11-27T10:00:00Z 'main is red: lint'
d
check 'a stretch that starts as another ends joins it' 'WITHIN 8.3 1 120' "$out"
i 4 2026-11-27T11:00:00Z open
d
check 'a stretch still open is counted up to now' 'WITHIN 12.5 2 120' "$out"
i 5 2026-11-27T08:10:00Z 2026-11-27T08:20:00Z 'main is red: db-check'
d
check 'a stretch inside another adds nothing' 'WITHIN 12.5 2 120' "$out"

fresh
i 1 2026-11-26T10:00:00Z 2026-11-26T11:50:00Z
d
check 'a stretch closed before the window is not counted' 'WITHIN 0 0 0' "$out"
fresh
i 1 2026-11-26T11:00:00Z 2026-11-26T13:00:00Z
d
check 'a stretch begun before the window: its red time is clipped, it is no new escape, its length is whole' \
  'WITHIN 4.1 0 120' "$out"
i 2 2026-11-26T12:30:00Z 2026-11-26T12:40:00Z 'main is red: lint' '' no 2026-11-27T12:30:00Z
d
check 'an issue created after now is not counted' 'WITHIN 4.1 0 120' "$out"

# Each threshold alone.
fresh
i 1 2026-11-27T00:00:00Z 2026-11-27T03:00:00Z
i 2 2026-11-27T04:00:00Z 2026-11-27T07:00:00Z
d
check '25% exactly is within budget' 'WITHIN 25 2 180' "$out"
i 3 2026-11-27T08:00:00Z 2026-11-27T08:01:00Z
d
check 'share over 25% alone breaches' "OPEN $UNTIL 25 3 180 share" "$out"
fresh
for n in 1 2 3 4 5 6; do i "$n" "2026-11-27T0${n}:00:00Z" "2026-11-27T0${n}:05:00Z"; done
d
check '6 stretches is within budget' 'WITHIN 2 6 5' "$out"
i 7 2026-11-27T07:00:00Z 2026-11-27T07:05:00Z
d
check '7 stretches alone breach' "OPEN $UNTIL 2.4 7 5 escapes" "$out"
fresh
i 1 2026-11-27T01:00:00Z 2026-11-27T05:00:00Z
d
check 'a 4-hour stretch is within budget' 'WITHIN 16.6 1 240' "$out"
fresh
i 1 2026-11-27T01:00:00Z 2026-11-27T05:01:00Z
d
check 'a stretch over 4 hours alone breaches' "OPEN $UNTIL 16.7 1 241 longest" "$out"
fresh
i 1 2026-11-25T12:00:00Z open
d
check 'red for two days: share and longest' "OPEN $UNTIL 100 0 2880 share,longest" "$out"

# Which issues count.
fresh
i 1 2026-11-27T01:00:00Z 2026-11-27T06:00:00Z 'main is red: test' someone
i 2 2026-11-27T01:00:00Z 2026-11-27T06:00:00Z 'red: test'
i 3 2026-11-27T01:00:00Z 2026-11-27T06:00:00Z 'Main is red: test'
d
check 'issues not opened by the bot, or with another title, are ignored' 'WITHIN 0 0 0' "$out"
fresh
i 1 2026-11-25T12:00:00Z open 'main is red: Evals'
i 2 2026-11-27T08:00:00Z 2026-11-27T09:00:00Z 'main is red: Evals (macOS)'
i 3 2026-11-25T12:00:00Z open 'main is red: check-evals'
d
check 'the nightly evals red stretch does not count under either title; a look-alike does' 'WITHIN 4.1 1 60' "$out"
fresh
i 1 2026-11-25T12:00:00Z open 'main schedule is red: ci-steward'
d
check 'a scheduled workflow red streak does not count' 'WITHIN 0 0 0' "$out"
fresh
i 1 2026-11-27T01:00:00Z 2026-11-27T02:00:00Z 'main is red: test' "$BOT" no 2026-11-27T01:30:00Z
d
check 'no marker: the stretch starts at the issue creation' 'WITHIN 2 1 30' "$out"
d '.issues[0].body = "<!-- main-red-alarm since=yesterday sha=x notified=none -->"'
check 'a bad marker: the stretch starts at the issue creation' 'WITHIN 2 1 30' "$out"
d '.issues[0].closed = null'
check 'closed with no close time: not counted' 'WITHIN 0 0 0' "$out"

# The hold.
fresh
i 1 2026-11-27T01:00:00Z 2026-11-27T06:00:00Z
HOLD='{"number": 90, "until": "2026-11-28T01:00:00Z"}'
d
check 'breached with a hold open: extend it' "EXTEND 90 $UNTIL 20.8 1 300 longest" "$out"
fresh
HOLD='{"number": 90, "until": "2026-11-27T12:30:00Z"}'
d
check 'within budget, the hold not over: hold' 'HOLD 90 2026-11-27T12:30:00Z 0 0 0' "$out"
d . 2026-11-27T12:30:00Z
check 'within budget, the hold over: clear' 'CLEAR 90 0 0 0' "$out"
HOLD='{"number": 90, "until": null}'
d
check 'a hold with no until: clear' 'CLEAR 90 0 0 0' "$out"

echo 'not json' >"$tmp/f.json"
"$SCRIPT" decide "$tmp/f.json" >/dev/null 2>&1
check 'unreadable facts: exit 2' 2 "$?"
fresh
d '.now = "yesterday"'
check 'a bad clock is an error, never a decision' yes "$(grep -q 'could not decide' <<<"$out" && echo yes || echo no)"
"$SCRIPT" >/dev/null 2>&1
check 'no arguments: usage' 2 "$?"
"$SCRIPT" act extra >/dev/null 2>&1
check 'act takes no arguments' 2 "$?"

# --- act, through a stub gh on PATH ---
mkdir -p "$tmp/bin"
FX=$tmp/fx
cat >"$tmp/bin/gh" <<'EOF'
#!/usr/bin/env bash
# Writes go to $WRITES, one line per call, each body= value replaced by @<n>
# and saved to $BODIES/<n>. Reads are logged to $READS.
gh_jq() { jq -rc "($1
) | if . == null then \"\" else . end" "${@:2}"; }
filter=.
args=("$@")
for ((i = 0; i < ${#args[@]}; i++)); do [ "${args[$i]}" = --jq ] && filter=${args[$((i + 1))]}; done
if [[ " $* " == *" --method "* ]]; then
  line=
  skip=
  for a in "$@"; do
    if [ -n "$skip" ]; then skip=; continue; fi
    case "$a" in
      --jq) skip=1; continue ;;
      body=*)
        n=$(($(ls "$BODIES" | wc -l) + 1))
        printf '%s' "${a#body=}" >"$BODIES/$n"
        a="body=@$n"
        ;;
    esac
    line+="${line:+ }$a"
  done
  printf '%s\n' "$line" >>"$WRITES"
  case "$*" in
    *"--method POST repos/made-up/repo/issues -f"*) echo 4242 ;;
  esac
  exit 0
fi
printf '%s\n' "$*" >>"$READS"
case "$*" in
  *"/labels/red-budget"*) [ -f "$FX/label" ] || exit 1; echo '{}'; exit 0 ;;
  *"state=open&labels=main-red"*) f=open ;;
  *"state=closed&labels=main-red"*) f=closed ;;
  *"state=open&labels=red-budget"*) f=holds ;;
  *) echo "stub gh: unexpected $*" >&2; exit 1 ;;
esac
[ -f "$FX/$f" ] || exit 1
# Two pages, the way --paginate --jq prints them.
jq -c '.[:1]' "$FX/$f" >"$FX/.p1"; jq -c '.[1:]' "$FX/$f" >"$FX/.p2"
gh_jq "$filter" "$FX/.p1"; gh_jq "$filter" "$FX/.p2"
EOF
chmod +x "$tmp/bin/gh"
gi() { # file number since closed|open [title] [user]
  jq --argjson n "$2" --arg s "$3" --arg c "$4" --arg t "${5:-main is red: test}" --arg u "${6:-$BOT}" \
    '. + [{number: $n, title: $t, user: {login: $u}, state: (if $c == "open" then "open" else "closed" end),
      created_at: $s, closed_at: (if $c == "open" then null else $c end),
      body: "<!-- main-red-alarm since=\($s) sha=\("0" * 40) notified=none -->"}]' "$FX/$1" >"$FX/.i" && mv "$FX/.i" "$FX/$1"
}
hold_fx() { # number until [title] [user]
  jq --argjson n "$1" --arg u "$2" --arg t "${3:-$HOLD_TITLE}" --arg l "${4:-$BOT}" \
    '. + [{number: $n, title: $t, user: {login: $l}, body: "<!-- red-budget until=\($u) -->\ntext"}]' \
    "$FX/holds" >"$FX/.i" && mv "$FX/.i" "$FX/holds"
}
reset_act() {
  rm -rf "$FX" "$tmp/bodies"
  mkdir -p "$FX" "$tmp/bodies"
  : >"$tmp/writes"
  : >"$tmp/reads"
  : >"$tmp/summary"
  for f in open closed holds; do echo '[]' >"$FX/$f"; done
  touch "$FX/label"
}
run_act() {
  (cd "$tmp" && PATH="$tmp/bin:$PATH" NOW="${1:-$NOW}" REPO=made-up/repo WRITES="$tmp/writes" READS="$tmp/reads" \
    BODIES="$tmp/bodies" FX="$FX" GITHUB_STEP_SUMMARY="$tmp/summary" bash "$SCRIPT" act) >"$tmp/act.out" 2>"$tmp/act.err"
  rc=$?
}
writes() { cat "$tmp/writes"; }
line() { grep -qxF -- "$2" "$tmp/bodies/$1" && echo yes || echo no; } # a whole line

reset_act
gi closed 1 2026-11-27T08:00:00Z 2026-11-27T09:00:00Z
run_act
check 'within budget: act exits 0' 0 "$rc"
check 'within budget: no write at all' '' "$(writes)"
check 'within budget: the numbers are in the job summary' yes \
  "$(grep -qF 'Share 4.1% (budget 25%), 1 stretches begun (budget 6), longest 60 min (budget 240)' "$tmp/summary" && echo yes || echo no)"
check 'closed issues are read from 24 hours before now' yes \
  "$(grep -qF 'state=closed&labels=main-red&per_page=100&since=2026-11-26T12:00:00Z' "$tmp/reads" && echo yes || echo no)"

reset_act
rm "$FX/label"
gi closed 1 2026-11-27T01:00:00Z 2026-11-27T06:00:00Z
gi open 2 2026-11-27T11:00:00Z open 'main is red: lint'
gi open 3 2026-11-27T11:00:00Z open 'main is red: lint' someone
run_act
check 'OPEN: act exits 0' 0 "$rc"
check 'OPEN: the label, then one issue' \
  "api --method POST repos/made-up/repo/labels -f name=red-budget -f color=d93f0b -f description=Main spent its red budget: the queue runs affected tests again (DOR-5579)
api --method POST repos/made-up/repo/issues -f title=main's red budget is breached -f body=@1 -f labels[]=red-budget" "$(writes)"
check 'OPEN body: the marker first' "<!-- red-budget until=$UNTIL -->" "$(head -n 1 "$tmp/bodies/1")"
check 'OPEN body: share, from open and closed issues, the third not the bot' yes "$(line 1 '- Red share: 25% (budget 25%)')"
check 'OPEN body: stretches' yes "$(line 1 '- Red stretches begun in the window: 2 (budget 6)')"
check 'OPEN body: longest and what is over' 'yes yes' "$(line 1 '- Longest stretch: 300 min (budget 240)') $(line 1 '- Over: longest')"
check 'OPEN: the summary says breached and until when' yes \
  "$(grep -qF "BREACHED (longest): the hold runs until $UNTIL." "$tmp/summary" && echo yes || echo no)"

reset_act
gi closed 1 2026-11-27T01:00:00Z 2026-11-27T06:00:00Z
gi open 1 2026-11-27T01:00:00Z 2026-11-27T06:00:00Z
hold_fx 91 2026-11-28T01:00:00Z
hold_fx 90 2026-11-28T00:00:00Z
hold_fx 92 2026-11-28T00:00:00Z 'another title'
run_act
check 'EXTEND: the oldest hold issue gets the new until' 'api --method PATCH repos/made-up/repo/issues/90 -f body=@1' "$(writes)"
check 'EXTEND body: the new marker' "<!-- red-budget until=$UNTIL -->" "$(head -n 1 "$tmp/bodies/1")"
check 'the same issue read twice counts once' yes "$(line 1 '- Red share: 20.8% (budget 25%)')"

reset_act
hold_fx 90 2026-11-27T13:00:00Z
run_act
check 'HOLD: no write' '' "$(writes)"
run_act 2026-11-27T13:00:00Z
check 'CLEAR: a comment, then the close' \
  'api --method POST repos/made-up/repo/issues/90/comments -f body=@1
api --method PATCH repos/made-up/repo/issues/90 -f state=closed -f state_reason=completed' "$(writes)"
check 'CLEAR: the comment' 'Within budget and the hold is over: red share 0%, 0 stretches begun, longest 0 min, over the 24 hours before 2026-11-27T13:00:00Z.' \
  "$(cat "$tmp/bodies/1")"

reset_act
rm "$FX/closed"
run_act
check 'an unreadable issue list: exit 2, no write' '2 ' "$rc $(writes)"
reset_act
run_act yesterday
check 'a bad NOW: exit 2, no write' '2 ' "$rc $(writes)"

# --- the workflow ---
check 'a schedule every 30 minutes' "- cron: '22,52 * * * *'" "$(grep -o "\- cron: .*" "$WORKFLOW")"
check 'no secret is read' no "$(grep -q 'secrets\.' "$WORKFLOW" && echo yes || echo no)"
check 'the job may write issues, and read contents, nothing else' \
  "contents: read
issues: write" "$(sed -n '/^    permissions:/,/^    steps:/p' "$WORKFLOW" | sed -n 's/^      //p')"
check 'only the script is checked out, from the default branch' 'yes yes' \
  "$(grep -qF 'sparse-checkout: scripts/red-budget.sh' "$WORKFLOW" && echo yes || echo no) $(grep -qF 'ref: ${{ github.event.repository.default_branch }}' "$WORKFLOW" && echo yes || echo no)"
check 'the step runs act' 'bash scripts/red-budget.sh act' "$(sed -n 's/^        run: //p' "$WORKFLOW")"

echo "red-budget fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
