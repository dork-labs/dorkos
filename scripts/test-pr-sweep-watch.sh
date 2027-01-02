#!/usr/bin/env bash
# Fixture suite for scripts/pr-sweep-watch.sh. `decide` is pure; `mark` and
# `check` run against a stubbed `gh` that answers from files and logs every
# call. Needs bash and jq.
#
#   bash scripts/test-pr-sweep-watch.sh
set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SCRIPT=$repo_root/scripts/pr-sweep-watch.sh
tmp=$(mktemp -d -t pr-sweep-watch-test.XXXXXX)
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
export NOW=2026-11-26T12:00:00Z
state() { jq -n --arg s "$1" --arg t "$2" '{state: $s, checked_at: $t}' >"$tmp/state"; }

# --- decide ---
d() { # state checked_at [issue]
  state "$1" "$2"
  out=$("$SCRIPT" decide "$tmp/state" "$NOW" "${3:-}" 2>/dev/null)
  rc=$?
}
d on 2026-11-26T11:05:00Z
check 'a check an hour ago: quiet' 'QUIET fresh' "$out"
d on 2026-11-26T09:00:01Z
check 'just under three hours: quiet' 'QUIET fresh' "$out"
d on 2026-11-26T09:00:00Z
check 'three hours: open' 'OPEN 2026-11-26T09:00:00Z' "$out"
d on 2026-11-25T01:00:00Z 7
check 'still stopped, issue open: no second one' 'QUIET noted' "$out"
d on 2026-11-26T11:59:00Z 7
check 'a check finished: close' 'CLOSE 7 checked' "$out"
d off 2026-11-01T00:00:00Z
check 'turned off: quiet however old' 'QUIET off' "$out"
d off 2026-11-26T11:00:00Z 7
check 'turned off with an issue open: close' 'CLOSE 7 off' "$out"
d on 2026-11-26T12:05:00Z
check 'a few minutes of clock drift is fine' 'QUIET fresh' "$out"
d on 2026-11-27T12:00:00Z
check 'a time in the future is an error, not fresh' '2 ' "$rc $out"
d paused 2026-11-26T11:00:00Z
check 'an unknown state is an error' '2 ' "$rc $out"
d on yesterday
check 'an unreadable time is an error' '2 ' "$rc $out"

# --- a stubbed gh ---
cat >"$tmp/gh" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$GH_LOG"
[ -n "${FAIL_ON:-}" ] && [[ "$*" == *"$FAIL_ON"* ]] && exit 1
filter=.
args=("$@")
for ((i = 0; i < ${#args[@]}; i++)); do [ "${args[$i]}" = --jq ] && filter=${args[$((i + 1))]}; done
case "$*" in
  *"--method PUT"*"/contents/"*)
    left=$(cat "$FX/refusals" 2>/dev/null || echo 0)
    [ "$left" = 0 ] || { echo $((left - 1)) >"$FX/refusals"; exit 1; }
    ;;
  *"--method"*) echo '{"number":900}' | jq -r "$filter" ;;
  *"/contents/"*"--jq .sha"*) [ -f "$FX/state" ] || exit 1; echo 1111111111111111111111111111111111111111 ;;
  *"/contents/"*) cat "$FX/state" 2>/dev/null || exit 1 ;;
  *"/issues?"*) jq -r "$filter" "$FX/issues" ;;
  *"/labels/"*) exit 1 ;;
  *) echo "stub gh: unexpected $*" >&2; exit 1 ;;
esac
EOF
chmod +x "$tmp/gh"
export GH="$tmp/gh" GH_LOG="$tmp/gh.log" REPO=made-up/repo FX=$tmp OWNER_GITHUB_LOGIN=dev1 BACKOFF=0
run() {
  : >"$GH_LOG"
  out=$("$SCRIPT" "$@" 2>"$tmp/err")
  rc=$?
}
has() { grep -qF -- "$1" "$GH_LOG" && echo yes || echo no; }
count() { grep -cF -- "$1" "$GH_LOG"; }

# --- check ---
echo '[]' >"$tmp/issues"
state on 2026-11-26T11:05:00Z
run check
check 'fresh: exits 0 and writes nothing' '0 0' "$rc $(count '--method')"
state on 2026-11-25T01:00:00Z
run check
check 'stopped: opens one issue' 1 "$(count '--method POST repos/made-up/repo/issues -f title')"
check 'assigned to the owner' yes "$(has 'assignees[]=dev1')"
check 'with the time of the last check' yes "$(has 'has not finished since 2026-11-25T01:00:00Z.')"
check 'and no link' no "$(has http)"
FAIL_ON='assignees[]' run check
check 'an assignee GitHub refuses does not lose it' '0 Opened #900.' "$rc $(tail -1 <<<"$out")"
OWNER_GITHUB_LOGIN='' run check
check 'no owner login: opened all the same' '0 Opened #900.' "$rc $(tail -1 <<<"$out")"
T='The pull request sweep has stopped'
jq -n --arg t "$T" '[
  {number: 5, title: $t, user: {login: "dev2"}},
  {number: 6, title: "something else", user: {login: "github-actions[bot]"}},
  {number: 7, title: $t, user: {login: "github-actions[bot]"}}]' >"$tmp/issues"
run check
check 'an open issue: nothing more is written' 0 "$(count '--method')"
state on 2026-11-26T11:59:00Z
run check
check 'a check finished: closes its own issue only' '1 1' "$(count '--method PATCH') $(count 'issues/7 -f state=closed')"
state off 2026-11-26T11:59:00Z
run check
check 'turned off: closes and says so' yes "$(has 'The sweep is turned off.')"
rm "$tmp/state"
run check
check 'no state file: an error, not an all-clear' '2 0' "$rc $(count '--method')"
echo 'not json' >"$tmp/state"
run check
check 'an unreadable state: an error' '2 0' "$rc $(count '--method')"
state on 2026-11-25T01:00:00Z
FAIL_ON='/issues?' run check
check 'an unreadable issue list: an error, no second issue' '2 0' "$rc $(count '--method')"

# --- mark ---
run mark on
check 'mark says what it wrote' 'pr-sweep: on at 2026-11-26T12:00:00Z' "$out"
b64=$(sed -n 's/.*-f content=\([A-Za-z0-9+/=]*\).*/\1/p' "$GH_LOG")
check 'mark writes the state check reads' 'on 2026-11-26T12:00:00Z' "$(base64 --decode <<<"$b64" | jq -r '"\(.state) \(.checked_at)"')"
check 'to the data branch, over the file it read' yes "$(has 'branch=ci-steward-data')$(has 'sha=1111111111111111111111111111111111111111' | sed 's/yes//')"
check 'and never under a person'"'"'s name' yes "$(has 'author[email]=ci-steward@users.noreply.github.com')"
rm "$tmp/state"
run mark off
check 'the first write has no sha' '0 no' "$rc $(has ' sha=')"
echo 2 >"$tmp/refusals"
run mark on
check 'a lost race is tried again' '0 3' "$rc $(count '--method PUT')"
echo 9 >"$tmp/refusals"
run mark on
check 'four refusals: exit 2' '2 4' "$rc $(count '--method PUT')"
run mark maybe
check 'mark: an unknown state is a usage error' 2 "$rc"
run
check 'no arguments is a usage error' 2 "$rc"

# --- the workflow runs it, and even when the alarm before it failed ---
wf=$repo_root/.github/workflows/ci-main-red-alarm.yml
check 'ci-main-red-alarm.yml runs the check' yes "$(grep -qF 'bash scripts/pr-sweep-watch.sh check' "$wf" && echo yes || echo no)"
check 'and checks the script out' yes "$(grep -qE '^ +scripts/pr-sweep-watch.sh$' "$wf" && echo yes || echo no)"
check 'whatever the step before it did' yes "$(grep -B2 -A12 'name: .*sweep' "$wf" | grep -F 'if: ${{ !cancelled() }}' >/dev/null && echo yes || echo no)"

echo "pr-sweep-watch fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
