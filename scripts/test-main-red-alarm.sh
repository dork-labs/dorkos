#!/usr/bin/env bash
# Fixture suite for scripts/main-red-alarm.sh (DOR-5579). `decide` is pure and
# is pinned case by case; `act` runs against a stub `gh` on PATH that answers
# from fixture files and logs every write call, so its exact writes are pinned
# too. Needs bash and jq.
#
#   bash scripts/test-main-red-alarm.sh
set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SCRIPT=$repo_root/scripts/main-red-alarm.sh
WORKFLOW=$repo_root/.github/workflows/ci-main-red-alarm.yml
tmp=$(mktemp -d -t main-red-alarm-test.XXXXXX)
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
s() { printf '%040d' "$1"; } # commit i
NOW=2026-11-26T12:00:00Z

# --- decide ---
# Runs are added with r; d builds the facts (with ISSUE, or none) and decides.
RUNS='[]'
ISSUE=null
r() { # id conclusion created [status] [attempt] [updated]
  RUNS=$(jq --argjson id "$1" --arg co "$2" --arg c "$3" --arg st "${4:-completed}" --argjson a "${5:-1}" \
    --arg u "${6:-$3}" --arg sha "$(s "$1")" \
    '. + [{id: $id, sha: $sha, status: $st, conclusion: (if $co == "null" then null else $co end),
      attempt: $a, created: $c, updated: $u}]' <<<"$RUNS")
}
d() {
  jq -n --arg now "${2:-$NOW}" --argjson runs "$RUNS" --argjson i "$ISSUE" \
    '{workflow: "browser-test", now: $now, runs: $runs, issue: $i}' | jq "${1:-.}" >"$tmp/f.json"
  out=$("$SCRIPT" decide "$tmp/f.json" 2>&1)
}
fresh() {
  RUNS='[]'
  ISSUE=null
}
issue() { ISSUE=$(jq -n --argjson n "$1" --arg s "$2" --arg sha "$3" --arg no "${4:-}" \
  '{number: $n, since: $s, sha: $sha, notified: (if $no == "" then null else $no end)}'); }

fresh
d
check 'no push runs: nothing to do' 'QUIET no-runs' "$out"
r 1 success 2026-11-26T09:00:00Z
d
check 'green, no issue: nothing to do' 'QUIET green' "$out"
r 2 failure 2026-11-26T10:31:00Z
d
check 'red after green: open, first red is that run' "RED $(s 2) 2 2026-11-26T10:31:00Z 89 2 found" "$out"
r 3 cancelled 2026-11-26T10:40:00Z
r 4 failure 2026-11-26T11:00:00Z
r 5 skipped 2026-11-26T11:10:00Z
d
check 'cancelled and skipped runs are passed over; the stretch starts at its oldest red' \
  "RED $(s 2) 2 2026-11-26T10:31:00Z 89 4 found" "$out"
r 6 null 2026-11-26T11:30:00Z in_progress 1
d
check 'a first attempt in flight is passed over' "RED $(s 2) 2 2026-11-26T10:31:00Z 89 4 found" "$out"
r 7 null 2026-11-26T11:20:00Z in_progress 2
d
check 'a re-run in flight at the head holds everything' 'QUIET pending' "$out"

fresh
r 1 success 2026-11-26T09:00:00Z
r 2 success 2026-11-26T10:00:00Z completed 2 2026-11-26T10:50:00Z
d
check 'a run counts by its latest attempt' 'QUIET green' "$out"
fresh
r 1 timed_out 2026-11-26T11:00:00Z
d
check 'a timeout is red, and no green in the window says so' "RED $(s 1) 1 2026-11-26T11:00:00Z 60 1 window-start" "$out"
fresh
r 1 success 2026-11-26T10:00:00Z
r 2 startup_failure 2026-11-26T11:00:00Z
d
check 'a startup failure is red' "RED $(s 2) 2 2026-11-26T11:00:00Z 60 2 found" "$out"
fresh
r 1 failure 2026-11-26T10:00:00Z
r 2 action_required 2026-11-26T11:00:00Z
r 3 neutral 2026-11-26T11:10:00Z
d
check 'other conclusions are neither red nor green' "RED $(s 1) 1 2026-11-26T10:00:00Z 120 1 window-start" "$out"

# An open issue: escalation, then restore.
fresh
r 1 success 2026-11-26T09:00:00Z
r 2 failure 2026-11-26T11:30:00Z
issue 50 2026-11-26T11:30:00Z "$(s 2)"
d
check 'red 30 min, issue open: nothing new' 'QUIET red-noted' "$out"
d . 2026-11-26T12:29:00Z
check 'red 59 min: not yet' 'QUIET red-noted' "$out"
d . 2026-11-26T12:30:00Z
check 'red 60 min, never said: still red' 'STILL-RED 50 60 2' "$out"
issue 50 2026-11-26T11:30:00Z "$(s 2)" 2026-11-26T12:30:00Z
d . 2026-11-26T14:29:00Z
check 'said 119 min ago: not yet' 'QUIET red-noted' "$out"
d . 2026-11-26T14:30:00Z
check 'said 2 h ago: still red again' 'STILL-RED 50 180 2' "$out"
r 3 failure 2026-11-26T14:00:00Z
d . 2026-11-26T14:30:00Z
check 'still red names the newest red run' 'STILL-RED 50 180 3' "$out"
r 4 success 2026-11-26T14:10:00Z completed 1 2026-11-26T14:50:00Z
d . 2026-11-26T15:00:00Z
check 'green: restored, minutes to the green run finishing' 'RESTORED 50 200 4' "$out"
r 5 failure 2026-11-26T14:55:00Z
d . 2026-11-26T15:00:00Z
check 'green then red again: the first stretch is restored at that green' 'RESTORED 50 200 4' "$out"
d '.issue = null' 2026-11-26T15:00:00Z
check '... and the new stretch opens its own issue' "RED $(s 5) 5 2026-11-26T14:55:00Z 5 5 found" "$out"
fresh
r 1 success 2026-11-26T09:00:00Z
r 2 success 2026-11-26T11:30:00Z completed 2 2026-11-26T11:55:00Z
issue 50 2026-11-26T11:30:00Z "$(s 2)"
d
check 'the first red run re-run green: restored' 'RESTORED 50 25 2' "$out"
fresh
r 2 failure 2026-11-26T11:30:00Z
r 1 success 2026-11-26T09:00:00Z
issue 50 2026-11-26T11:00:00Z unknown
d . 2026-11-26T12:00:00Z
check 'a green run before the stretch began restores nothing' 'STILL-RED 50 60 2' "$out"

# Nov 26-29: the rolling browser run, cancelled between runs, red for days.
fresh
r 10 success 2026-11-26T09:40:00Z
r 11 cancelled 2026-11-26T10:05:00Z
r 12 failure 2026-11-26T10:31:00Z
for i in 13 14 15 16; do r "$i" cancelled "2026-11-26T1${i: -1}:00:00Z"; done
r 17 failure 2026-11-26T11:45:00Z
d . 2026-11-26T11:50:00Z
check 'Nov 26: one poll after the red run, the stretch is opened from 10:31' \
  "RED $(s 12) 12 2026-11-26T10:31:00Z 79 17 found" "$out"

# Scheduled workflows found on main (Dec 8): a streak of 2, and no STILL-RED.
fresh
r 1 success 2026-11-25T03:00:00Z
r 2 failure 2026-11-26T03:00:00Z
d '. + {streak: 2, escalate: false}'
check 'streak 2: one red run after a green is not enough' 'QUIET red-short' "$out"
r 3 cancelled 2026-11-26T15:00:00Z
r 4 timed_out 2026-11-27T03:00:00Z
d '. + {streak: 2, escalate: false}' 2026-11-27T04:00:00Z
check 'streak 2: two red runs in a row (a cancelled one passed over) opens from the first' \
  "RED $(s 2) 2 2026-11-26T03:00:00Z 1500 4 found" "$out"
fresh
r 1 failure 2026-11-26T03:00:00Z
r 2 success 2026-11-26T15:00:00Z
r 3 failure 2026-11-27T03:00:00Z
d '. + {streak: 2, escalate: false}' 2026-11-27T04:00:00Z
check 'streak 2: red, green, red is not a streak' 'QUIET red-short' "$out"
fresh
r 1 failure 2026-11-26T03:00:00Z
r 2 failure 2026-11-27T03:00:00Z
issue 50 2026-11-26T03:00:00Z "$(s 1)"
d '. + {streak: 2, escalate: false}' 2026-11-28T00:00:00Z
check 'no escalation: red for a day with an issue open says nothing' 'QUIET red-noted' "$out"
d '. + {escalate: "no"}' 2026-11-28T00:00:00Z
check 'only escalate false turns escalation off' "STILL-RED 50 2700 2" "$out"
d '. + {streak: "two"}' 2026-11-28T00:00:00Z
check 'a streak that is not a number counts as 1' "STILL-RED 50 2700 2" "$out"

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
mkdir -p "$tmp/bin" "$tmp/fx"
FX=$tmp/fx
cat >"$tmp/bin/gh" <<'EOF'
#!/usr/bin/env bash
# Writes go to $WRITES, one line per call, each body= value replaced by
# @<n> and saved to $BODIES/<n>.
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
    *"assignees[]="*) [ -f "$FX/refuse-assignee" ] && exit 1 ;;
  esac
  case "$*" in
    *"--method POST repos/made-up/repo/issues -f"*) echo 4242 ;;
  esac
  exit 0
fi
case "$*" in
  *"/labels/main-red"*) [ -f "$FX/label" ] || exit 1; echo '{}'; exit 0 ;;
  *"/issues?state=open"*) f=issues ;;
  *"/actions/workflows/"*"/runs"*)
    printf '%s\n' "$*" >>"$FX/reads"
    f=runs-$(sed -n 's#.*/actions/workflows/\([^/]*\)/runs.*#\1#p' <<<"$*")
    [ -f "$FX/$f" ] || { [ -f "$FX/runs-unreadable" ] && exit 1; echo '[]'; exit 0; }
    ;;
  *"/actions/runs?branch=main&event=schedule&"*)
    printf '%s\n' "$*" >>"$FX/reads"
    [ -f "$FX/schedule-unreadable" ] && exit 1
    f=schedule-runs
    [ -f "$FX/$f" ] || { echo '[]'; exit 0; }
    ;;
  *"/commits/"*"/pulls"*) printf '%s\n' "$*" >>"$FX/reads"; f=pulls ;;
  *) echo "stub gh: unexpected $*" >&2; exit 1 ;;
esac
[ -f "$FX/$f" ] || { echo "stub gh: no fixture $f" >&2; exit 1; }
if [ "$f" = issues ]; then
  # Two pages, the way --paginate --jq prints them.
  jq -c '.[:1]' "$FX/issues" >"$FX/.p1"; jq -c '.[1:]' "$FX/issues" >"$FX/.p2"
  gh_jq "$filter" "$FX/.p1"; gh_jq "$filter" "$FX/.p2"
else
  gh_jq "$filter" "$FX/$f"
fi
EOF
chmod +x "$tmp/bin/gh"
runs_fx() { # file, then "id conclusion created [attempt] [updated]" per run
  local file=$1 json='[]' id co c a u
  shift
  for spec in "$@"; do
    read -r id co c a u <<<"$spec"
    json=$(jq --argjson id "$id" --arg co "$co" --arg c "$c" --argjson a "${a:-1}" --arg u "${u:-$c}" --arg sha "$(s "$id")" \
      '. + [{id: $id, head_sha: $sha, status: "completed", conclusion: $co, run_attempt: $a, created_at: $c, updated_at: $u}]' <<<"$json")
  done
  jq -n --argjson r "$json" '{workflow_runs: $r}' >"$FX/runs-$file"
}
issue_fx() { # number title body [login]
  jq --argjson n "$1" --arg t "$2" --arg b "$3" --arg u "${4:-github-actions[bot]}" \
    '. + [{number: $n, title: $t, body: $b, created_at: "2026-11-26T11:00:00Z", user: {login: $u}}]' "$FX/issues" >"$FX/.i" &&
    mv "$FX/.i" "$FX/issues"
}
reset_act() {
  rm -rf "$FX" "$tmp/bodies"
  mkdir -p "$FX" "$tmp/bodies"
  : >"$tmp/writes"
  echo '[]' >"$FX/issues"
  echo '[{"number":321,"merged_at":"2026-11-26T10:30:00Z"}]' >"$FX/pulls"
  touch "$FX/label"
}
run_act() {
  (cd "$tmp" && PATH="$tmp/bin:$PATH" NOW="${1:-$NOW}" REPO=made-up/repo OWNER_GITHUB_LOGIN="${LOGIN_T-daltonpryce}" WRITES="$tmp/writes" BODIES="$tmp/bodies" FX="$FX" DISCOVER="${DISCOVER_T:-1}" \
    bash "$SCRIPT" act) >"$tmp/act.out" 2>"$tmp/act.err"
  rc=$?
}
writes() { cat "$tmp/writes"; }
body() { cat "$tmp/bodies/$1"; }
has() { grep -qF -- "$2" "$tmp/bodies/$1" && echo yes || echo no; }
line() { grep -qxF -- "$2" "$tmp/bodies/$1" && echo yes || echo no; } # a whole line

reset_act
runs_fx browser-test.yml '1 success 2026-11-26T09:00:00Z'
runs_fx test.yml '2 success 2026-11-26T09:00:00Z'
run_act
check 'all green: act exits 0' 0 "$rc"
check 'all green: no write at all' '' "$(writes)"
check 'Evals is read by its schedule runs on main' 1 \
  "$(grep -c 'repos/made-up/repo/actions/workflows/check-evals.yml/runs?branch=main&event=schedule&' "$FX/reads")"
check 'a workflow naming no event is read by its push runs on main' 1 \
  "$(grep -c 'repos/made-up/repo/actions/workflows/test.yml/runs?branch=main&event=push&' "$FX/reads")"

reset_act
rm "$FX/label"
runs_fx browser-test.yml '1 success 2026-11-26T09:00:00Z' '2 failure 2026-11-26T10:31:00Z' '3 failure 2026-11-26T11:31:00Z'
run_act
check 'RED: act exits 0' 0 "$rc"
check 'RED: the label, then one issue, with no assignee yet' \
  "api --method POST repos/made-up/repo/labels -f name=main-red -f color=b60205 -f description=A push-to-main workflow is red (main-red-alarm, DOR-5579)
api --method POST repos/made-up/repo/issues -f title=main is red: browser-test -f body=@1 -f labels[]=main-red" "$(writes)"
check 'RED body: the marker first' "<!-- main-red-alarm since=2026-11-26T10:31:00Z sha=$(s 2) notified=none -->" "$(body 1 | head -n 1)"
check 'RED body: the first red commit, linked' yes "$(has 1 "[\`$(s 2 | cut -c1-7)\`](https://github.com/made-up/repo/commit/$(s 2))")"
check 'RED body: the first red run' yes "$(line 1 '- First red run: https://github.com/made-up/repo/actions/runs/2')"
check 'RED body: the newest red run when it differs' yes "$(line 1 '- Newest red run: https://github.com/made-up/repo/actions/runs/3')"
check 'RED body: the merged PR' yes "$(line 1 '- Merged PR at that commit: #321')"
check 'RED body: minutes red' yes "$(line 1 '- Red since: 2026-11-26T10:31:00Z (89 min)')"
check 'RED body: no window note when a green run was found' no "$(has 1 'or earlier')"

reset_act
runs_fx test.yml '5 failure 2026-11-26T11:00:00Z'
echo '[]' >"$FX/pulls"
run_act
check 'no merged PR found, and no green in the window' 'yes yes' \
  "$(line 1 '- Merged PR at that commit: none found') $(has 1 'or earlier: no green push run is in the 100 newest')"
check 'no newest-run line when the first red run is the newest' no "$(has 1 'Newest red run')"

reset_act
runs_fx browser-test.yml '1 success 2026-11-26T09:00:00Z' '2 failure 2026-11-26T10:31:00Z'
issue_fx 50 'main is red: browser-test' "<!-- main-red-alarm since=2026-11-26T10:31:00Z sha=$(s 2) notified=none -->
body text"
LOGIN_T='' run_act
check 'STILL-RED, no owner login: the comment stands, nobody assigned' \
  'api --method PATCH repos/made-up/repo/issues/50 -f body=@1
api --method POST repos/made-up/repo/issues/50/comments -f body=@2' "$(writes)"
check 'STILL-RED, no owner login: the run fails' 2 "$rc"
check 'STILL-RED, no owner login: an error naming the variable' yes \
  "$(grep -qF '#50 not assigned: OWNER_GITHUB_LOGIN is empty or not a GitHub login' "$tmp/act.err" && echo yes || echo no)"

reset_act
runs_fx browser-test.yml '1 success 2026-11-26T09:00:00Z' '2 failure 2026-11-26T10:31:00Z'
issue_fx 50 'main is red: browser-test' "<!-- main-red-alarm since=2026-11-26T10:31:00Z sha=$(s 2) notified=none -->
body text"
run_act
check 'STILL-RED: the marker records the comment, then the comment' \
  'api --method PATCH repos/made-up/repo/issues/50 -f body=@1
api --method POST repos/made-up/repo/issues/50/comments -f body=@2
api --method POST repos/made-up/repo/issues/50/assignees -f assignees[]=daltonpryce' "$(writes)"
check 'STILL-RED: the new marker' "<!-- main-red-alarm since=2026-11-26T10:31:00Z sha=$(s 2) notified=$NOW -->
body text" "$(body 1)"
check 'STILL-RED: the comment' "\`browser-test\` is still red on main after 89 min. Newest red run: https://github.com/made-up/repo/actions/runs/2" "$(body 2)"
cp "$tmp/bodies/1" "$tmp/newbody"
jq --rawfile b "$tmp/newbody" '.[0].body = $b' "$FX/issues" >"$FX/.i" && mv "$FX/.i" "$FX/issues"
: >"$tmp/writes"
run_act 2026-11-26T13:00:00Z
check 'the next poll reads the marker: one hour later, nothing' '' "$(writes)"

reset_act
runs_fx browser-test.yml '1 success 2026-11-26T09:00:00Z' '2 failure 2026-11-26T10:31:00Z'
issue_fx 50 'main is red: browser-test' "<!-- main-red-alarm since=2026-11-26T10:31:00Z sha=$(s 2) notified=none -->"
touch "$FX/refuse-assignee"
run_act
check 'an assignee GitHub refuses: the still-red comment stands, act exits 0' \
  "0 api --method POST repos/made-up/repo/issues/50/comments -f body=@2" "$rc $(writes | sed -n 2p)"

reset_act
runs_fx browser-test.yml '1 success 2026-11-26T09:00:00Z' '2 failure 2026-11-26T10:31:00Z'
issue_fx 50 'main is red: browser-test' 'a body whose marker was edited away'
run_act
check 'a body without a marker: since is the issue creation, and a marker is added' \
  "<!-- main-red-alarm since=2026-11-26T11:00:00Z sha=unknown notified=$NOW -->
a body whose marker was edited away" "$(body 1)"

reset_act
runs_fx browser-test.yml '1 failure 2026-11-26T10:31:00Z' '2 success 2026-11-26T11:00:00Z 1 2026-11-26T11:40:00Z'
issue_fx 50 'main is red: browser-test' "<!-- main-red-alarm since=2026-11-26T10:31:00Z sha=$(s 1) notified=none -->"
run_act
check 'RESTORED: a comment, then the close' \
  'api --method POST repos/made-up/repo/issues/50/comments -f body=@1
api --method PATCH repos/made-up/repo/issues/50 -f state=closed -f state_reason=completed' "$(writes)"
check 'RESTORED: the comment names the minutes and the green run' \
  "\`browser-test\` is green on main again after 69 min red: https://github.com/made-up/repo/actions/runs/2" "$(body 1)"

reset_act
runs_fx browser-test.yml '1 failure 2026-11-26T10:31:00Z' '2 success 2026-11-26T11:00:00Z 1 2026-11-26T11:40:00Z' \
  '3 failure 2026-11-26T11:45:00Z'
issue_fx 50 'main is red: browser-test' "<!-- main-red-alarm since=2026-11-26T10:31:00Z sha=$(s 1) notified=none -->"
run_act
check 'green then red again between polls: close the old stretch, open a new one' \
  'api --method POST repos/made-up/repo/issues/50/comments -f body=@1
api --method PATCH repos/made-up/repo/issues/50 -f state=closed -f state_reason=completed
api --method POST repos/made-up/repo/issues -f title=main is red: browser-test -f body=@2 -f labels[]=main-red' "$(writes)"
check '... the new stretch starts at its own first red' yes "$(has 2 "since=2026-11-26T11:45:00Z sha=$(s 3)")"

reset_act
runs_fx browser-test.yml '2 failure 2026-11-26T11:30:00Z'
issue_fx 60 'main is red: browser-test' 'not ours' someone
issue_fx 61 'main is red: browser-test (copy)' 'not ours either'
run_act
check 'issues not opened by the alarm, or with another title, are not its issue' \
  'api --method POST repos/made-up/repo/issues -f title=main is red: browser-test -f body=@1 -f labels[]=main-red' "$(writes)"

reset_act
runs_fx lint.yml '2 failure 2026-11-26T11:30:00Z'
issue_fx 70 'main is red: codex-binary-macos' "<!-- main-red-alarm since=2026-11-26T11:40:00Z sha=$(s 9) notified=none -->"
issue_fx 71 'main is red: lint' "<!-- main-red-alarm since=2026-11-26T11:30:00Z sha=$(s 2) notified=none -->"
run_act
check 'the second page of open issues is read too (lint already open: nothing)' '' "$(writes)"
check 'every workflow is polled' 9 "$(grep -c ': QUIET\|: RED\|: STILL\|: RESTORED' "$tmp/act.out")"

reset_act
touch "$FX/runs-unreadable"
runs_fx test.yml '5 failure 2026-11-26T11:00:00Z'
run_act
check 'an unreadable workflow fails the poll' 2 "$rc"
check '... after the others were still handled' \
  'api --method POST repos/made-up/repo/issues -f title=main is red: test -f body=@1 -f labels[]=main-red' "$(writes)"

reset_act
runs_fx check-evals.yml '1 success 2026-11-26T08:00:00Z' '2 failure 2026-11-26T11:00:00Z'
run_act
check 'Evals red: one issue' \
  'api --method POST repos/made-up/repo/issues -f title=main is red: check-evals -f body=@1 -f labels[]=main-red' "$(writes)"
check 'Evals red: the body names its schedule run' yes \
  "$(line 1 '`check-evals` is red on main: its newest completed schedule run failed.')"

# --- scheduled workflows found on main (Dec 8) ---
sched_fx() { # "name|file" per workflow: one schedule run each, as the list API returns them
  local json='[]' spec
  for spec in "$@"; do
    json=$(jq --arg n "${spec%%|*}" --arg p ".github/workflows/${spec#*|}" '. + [{name: $n, path: $p}]' <<<"$json")
  done
  jq -n --argjson r "$json" '{workflow_runs: $r}' >"$FX/schedule-runs"
}
reset_act
sched_fx 'ci-steward|ci-steward.yml' 'check-evals|check-evals.yml' 'ci-steward|ci-steward.yml' 'bad`name|x.yml' 'odd|dynamic/thing' \
  'desktop-windows-package-dry-run|desktop-windows-package-dry-run.yml'
runs_fx ci-steward.yml '1 success 2026-11-25T05:00:00Z' '2 failure 2026-11-26T05:00:00Z'
run_act
check 'found workflow, one red run: no write' '0 ' "$rc $(writes)"
check 'found workflow: read by its schedule runs on main, once' 1 \
  "$(grep -c 'repos/made-up/repo/actions/workflows/ci-steward.yml/runs?branch=main&event=schedule&' "$FX/reads")"
check 'a workflow WORKFLOWS reads by schedule is not read twice' 1 \
  "$(grep -c 'repos/made-up/repo/actions/workflows/check-evals.yml/runs' "$FX/reads")"
check 'a SELF_ALERTING workflow is never read' 0 \
  "$(grep -c 'workflows/desktop-windows-package-dry-run.yml' "$FX/reads")"
check 'names or paths outside the safe shape are skipped' 0 \
  "$(grep -c 'workflows/x.yml\|workflows/thing' "$FX/reads")"
check 'found workflow: polled with a streak' 'ci-steward: QUIET red-short' "$(grep '^ci-steward:' "$tmp/act.out")"
check 'one page of fewer than 100 runs: no second page' 1 "$(grep -c 'event=schedule&per_page=100&page=' "$FX/reads")"

reset_act
sched_fx 'ci-steward|ci-steward.yml' 'security-codeql|security-codeql.yml'
runs_fx ci-steward.yml '1 success 2026-11-25T05:00:00Z' '2 failure 2026-11-26T05:00:00Z' '3 failure 2026-11-26T11:00:00Z'
runs_fx security-codeql.yml '4 failure 2026-11-20T05:00:00Z' '5 failure 2026-11-26T05:00:00Z'
run_act
check 'two red in a row: one issue each, no PR lookup, no assignee' \
  'api --method POST repos/made-up/repo/issues -f title=main schedule is red: ci-steward -f body=@1 -f labels[]=main-red
api --method POST repos/made-up/repo/issues -f title=main schedule is red: security-codeql -f body=@2 -f labels[]=main-red' "$(writes)"
check 'schedule RED body: the marker first' "<!-- main-red-alarm since=2026-11-26T05:00:00Z sha=$(s 2) notified=none -->" "$(body 1 | head -n 1)"
check 'schedule RED body: the streak' yes "$(line 1 '`ci-steward` is red on main: its newest 2 or more completed schedule runs in a row failed.')"
check 'schedule RED body: the default owner' yes "$(line 1 '- Owner: ci-steward')"
check 'schedule RED body: an owner from the table' yes "$(line 2 '- Owner: security-auditor')"
check 'schedule RED body: first and newest red runs' 'yes yes' \
  "$(line 1 '- First red run: https://github.com/made-up/repo/actions/runs/2') $(line 1 '- Newest red run: https://github.com/made-up/repo/actions/runs/3')"
check 'schedule RED body: no green in the window says so' yes "$(has 2 'or earlier: no green schedule run is in the 100 newest')"
check 'schedule RED body: out of the red budget, and no PR line' 'yes no' \
  "$(has 1 'It counts toward no red budget.') $(has 1 'Merged PR')"
check 'schedule RED: no merged-PR lookup' 0 "$(grep -c '/commits/' "$FX/reads")"
: >"$tmp/writes"
: >"$FX/reads"
DISCOVER_T=0 run_act
check 'DISCOVER=0: no schedule list read, no schedule issue' '0 0 ' \
  "$rc $(grep -c 'repo/actions/runs?branch=main&event=schedule' "$FX/reads") $(writes)"

reset_act
sched_fx 'ci-steward|ci-steward.yml'
runs_fx ci-steward.yml '2 failure 2026-11-24T05:00:00Z' '3 failure 2026-11-25T05:00:00Z'
issue_fx 80 'main schedule is red: ci-steward' "<!-- main-red-alarm since=2026-11-24T05:00:00Z sha=$(s 2) notified=none -->"
run_act
check 'an open schedule issue red for days: no comment, no assignee' '0 ' "$rc $(writes)"
runs_fx ci-steward.yml '2 failure 2026-11-24T05:00:00Z' '3 failure 2026-11-25T05:00:00Z' '4 success 2026-11-26T05:00:00Z 1 2026-11-26T05:20:00Z'
run_act
check 'green again: comment and close' \
  'api --method POST repos/made-up/repo/issues/80/comments -f body=@1
api --method PATCH repos/made-up/repo/issues/80 -f state=closed -f state_reason=completed' "$(writes)"

reset_act
issue_fx 81 'main is red: ci-steward' "<!-- main-red-alarm since=2026-11-24T05:00:00Z sha=$(s 2) notified=none -->"
sched_fx 'ci-steward|ci-steward.yml'
runs_fx ci-steward.yml '2 failure 2026-11-24T05:00:00Z' '3 failure 2026-11-25T05:00:00Z'
run_act
check 'a main-is-red issue is not a schedule issue: a schedule issue opens' \
  'api --method POST repos/made-up/repo/issues -f title=main schedule is red: ci-steward -f body=@1 -f labels[]=main-red' "$(writes)"

reset_act
sched_fx 'nightly-new|nightly.yml' 'nightly-old|nightly.yml'
runs_fx nightly.yml '1 failure 2026-11-25T05:00:00Z' '2 failure 2026-11-26T05:00:00Z'
run_act
check 'a renamed workflow is watched once, under its newest name' \
  'api --method POST repos/made-up/repo/issues -f title=main schedule is red: nightly-new -f body=@1 -f labels[]=main-red' "$(writes)"

reset_act
jq -n '{workflow_runs: [range(100) | {name: "ci-steward", path: ".github/workflows/ci-steward.yml"}]}' >"$FX/schedule-runs"
run_act
check 'a full page reads the next, up to three pages' 3 "$(grep -c 'event=schedule&per_page=100&page=' "$FX/reads")"

reset_act
touch "$FX/schedule-unreadable"
runs_fx test.yml '5 failure 2026-11-26T11:00:00Z'
run_act
check 'schedule runs unreadable: exit 2, after the listed workflows were handled' \
  '2 api --method POST repos/made-up/repo/issues -f title=main is red: test -f body=@1 -f labels[]=main-red' "$rc $(writes)"

reset_act
run_act yesterday
check 'a bad NOW: exit 2, no write' "2 " "$rc $(writes)"

# --- the workflow ---
yml_list=$(awk '/^  workflow_run:/{w=1} w && /^    workflows:/{l=1; next} l && /^      - /{sub(/^      - /, ""); print; next} l{exit}' "$WORKFLOW" | sort)
script_list=$(sed -n "/^WORKFLOWS='/,/'$/p" "$SCRIPT" | sed "s/^WORKFLOWS='//; s/'$//" | cut -d'|' -f1 | sort)
check 'the workflow_run list is the script WORKFLOWS' "$script_list" "$yml_list"
check 'nine workflows are watched' 9 "$(grep -c . <<<"$script_list")"
for f in $(sed -n "/^WORKFLOWS='/,/'$/p" "$SCRIPT" | sed "s/'//g" | cut -d'|' -f2); do
  check "WORKFLOWS names a real file: $f" yes "$([ -f "$repo_root/.github/workflows/$f" ] && echo yes || echo no)"
  n=$(sed -n 's/^name: *//p' "$repo_root/.github/workflows/$f" | head -n 1 | tr -d "'\"")
  check "WORKFLOWS pairs $f with its name" yes "$(grep -qxF "$n|$f" <(sed -n "/^WORKFLOWS='/,/'$/p" "$SCRIPT" | sed "s/'//g; s/^WORKFLOWS=//" | cut -d'|' -f1,2) && echo yes || echo no)"
done
check 'the job acts only on push or scheduled runs on main, the schedule, or a dispatch' yes \
  "$(grep -q "(github.event.workflow_run.event == 'push' || github.event.workflow_run.event == 'schedule')" "$WORKFLOW" && grep -q 'head_branch == github.event.repository.default_branch' "$WORKFLOW" && echo yes || echo no)"
check 'Evals is read by its schedule runs' 'check-evals|check-evals.yml|schedule' \
  "$(sed -n "/^WORKFLOWS='/,/'$/p" "$SCRIPT" | sed "s/'//g; s/^WORKFLOWS=//" | grep '^check-evals|')"
check 'every other workflow names no event, so it is read by its push runs' 1 \
  "$(sed -n "/^WORKFLOWS='/,/'$/p" "$SCRIPT" | sed "s/'//g; s/^WORKFLOWS=//" | grep -c '|.*|')"
check 'a schedule every 30 minutes' "- cron: '7,37 * * * *'" "$(grep -o "\- cron: .*" "$WORKFLOW")"
check 'no secret is read' no "$(grep -q 'secrets\.' "$WORKFLOW" && echo yes || echo no)"
step=$(sed -n 's/^        run: //p' "$WORKFLOW")
check 'the steps run act, then the sweep watch' $'bash scripts/main-red-alarm.sh act\nbash scripts/pr-sweep-watch.sh check' "$step"

echo "main-red-alarm fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
