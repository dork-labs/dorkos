#!/usr/bin/env bash
# Fixture suite for scripts/release/release-switch.sh.
# Runs the script against a stubbed `gh` that keeps the switch in a file,
# answers the run list from a script of reads, and logs every call. Needs bash
# and jq.
#
#   bash scripts/test-release-switch.sh
set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
script=$repo_root/scripts/release/release-switch.sh
tmp=$(mktemp -d -t release-switch-test.XXXXXX)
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

# READS: the status of the newest daily-release run at each read of the list,
# one word per read, the last one repeating; `unreadable` fails the read, and
# `two` is runs 42 and 41 both in progress. ENDS_42: how run 42 ended.
# ENDS: how run 41, the one it waits for, ended. SAYS: the warning its plan job
# left. NO_PLAN, NO_NOTES: 1 hides that job, or fails the read of its warnings.
# TURNED_OFF: 1 turns the switch off while it waits.
# A finished run and a dead queued one are always listed too.
# SET_FAILS, SET_LOST, DISPATCH_FAILS: 1 makes that call fail, or not stick.
mkdir -p "$tmp/bin"
cat >"$tmp/bin/gh" <<'STUB'
#!/usr/bin/env bash
args=$*
echo "gh ${args%%$'\n'*}" >>"$LOG"
case "$*" in
  'variable get DAILY_RELEASE_LIVE -R dork-labs/dorkos')
    [ -s "$SWITCH" ] || exit 1
    cat "$SWITCH"
    ;;
  'variable set DAILY_RELEASE_LIVE -R dork-labs/dorkos --body on')
    [ "${SET_FAILS:-0}" = 0 ] || exit 1
    [ "${SET_LOST:-0}" = 1 ] || echo on >"$SWITCH"
    ;;
  'api repos/dork-labs/dorkos/actions/workflows/daily-release.yml/runs?per_page=50 --jq '*)
    read -ra reads <<<"$READS"
    n=$(grep -c '/workflows/daily-release.yml/runs' "$LOG")
    [ "$n" -le "${#reads[@]}" ] || n=${#reads[@]}
    s=${reads[$((n - 1))]}
    [ "$s" != unreadable ] || exit 1
    [ "${TURNED_OFF:-0}" = 0 ] || echo off >"$SWITCH"
    two=''
    if [ "$s" = two ]; then
      s=in_progress
      two='{id: 42, status: "in_progress", created_at: (now | todateiso8601)},'
    fi
    jq -rn "{workflow_runs: [$two {id: 41, status: \"$s\", created_at: (now | todateiso8601)},
      {id: 40, status: \"completed\", created_at: (now | todateiso8601)},
      {id: 9, status: \"queued\", created_at: \"2026-01-01T00:00:00Z\"}]} | $4"
    ;;
  'api repos/dork-labs/dorkos/actions/runs/41 --jq '*)
    [ "${ENDS:-success}" != unreadable ] || exit 1
    jq -rn "{conclusion: \"${ENDS:-success}\"} | $4"
    ;;
  'api repos/dork-labs/dorkos/actions/runs/42 --jq '*)
    jq -rn "{conclusion: \"${ENDS_42:-success}\"} | $4"
    ;;
  'api repos/dork-labs/dorkos/actions/runs/4'[12]'/jobs?per_page=100 --jq '*)
    n=plan
    [ "${NO_PLAN:-0}" = 0 ] || n=other
    jq -rn "{jobs: [{id: 410, name: \"due\"}, {id: 411, name: \"$n\"}]} | $4"
    ;;
  'api repos/dork-labs/dorkos/check-runs/411/annotations?per_page=100 --jq '*)
    [ "${NO_NOTES:-0}" = 0 ] || exit 1
    jq -n --arg m "${SAYS:-daily-release: could not start release-wake.yml}" '[{message: $m}]' | jq -r "$4"
    ;;
  'workflow run '*)
    [ "${DISPATCH_FAILS:-0}" = 0 ] || exit 1
    [ "${NO_URL:-0}" = 1 ] || echo 'https://github.com/dork-labs/dorkos/actions/runs/77'
    ;;
  *) exit 1 ;;
esac
STUB
chmod +x "$tmp/bin/gh"

# switch <value before> [<arg>...]: exit code, value after, list reads, each dispatch.
switch() {
  : >"$tmp/log"
  printf '%s' "$1" >"$tmp/switch"
  shift
  PATH="$tmp/bin:$PATH" LOG=$tmp/log SWITCH=$tmp/switch READS=${READS:-completed} RELEASE_SWITCH_POLL_SECONDS=0 \
    bash "$script" "$@" >"$tmp/out" 2>&1
  echo "$? $(cat "$tmp/switch") $(grep -c '/workflows/daily-release.yml/runs' "$tmp/log") $(sed -n 's/^gh workflow run //p' "$tmp/log" | paste -sd'|' -)"
}
W='daily-release.yml -R dork-labs/dorkos --ref main -f action=advance'

check 'turns the switch on and starts one advance run' "0 on 1 $W" "$(switch off on)"
check '... only after it read the switch back' 'variable get|variable set|variable get|api|variable get|workflow run' \
  "$(sed -E -e 's/^gh api .*/api/' -e 's/^gh ([a-z]+ [a-z]+).*/\1/' "$tmp/log" | paste -sd'|' -)"
check '... and prints a link to it' 1 "$(grep -c 'https://github.com/dork-labs/dorkos/actions/runs/77$' "$tmp/out")"
check 'no link from gh: prints where the runs are' "0 on 1 $W 1" \
  "$(NO_URL=1 switch off on) $(grep -c 'Started one advance run: .*/workflows/daily-release.yml$' "$tmp/out")"
check 'already on: changes and starts nothing' '0 on 0 ' "$(switch on on)"

for s in queued pending waiting; do
  check "a $s run is the wake: starts no other" '0 on 1 ' "$(READS=$s switch off on)"
done
check 'a run in progress may have read off: waits for it, then starts one' "0 on 3 $W" \
  "$(READS='in_progress in_progress completed' switch off on)"
check 'a run that joins the line while it waits is the wake' '0 on 2 ' "$(READS='in_progress queued' switch off on)"
for e in failure cancelled timed_out unreadable; do
  check "the run it waited for ended as $e: starts nothing" '1 on 2 ' "$(ENDS=$e READS='in_progress completed' switch off on)"
done
check 'the run it waited for ended green on a REFUSE: starts nothing' '1 on 2  1' \
  "$(SAYS='daily-release: REFUSE made-up reason' READS='in_progress completed' switch off on) $(grep -c 'answered REFUSE.*/actions/runs/41$' "$tmp/out")"
check '... even with another run in line' '1 on 2 ' \
  "$(ENDS=failure READS='in_progress queued' switch off on)"
check 'two runs in progress: waits for both, then starts one' "0 on 3 $W" \
  "$(READS='two in_progress completed' switch off on)"
check '... the first one failed: starts nothing' '1 on 2 ' "$(ENDS_42=failure READS='two completed' switch off on)"
check '... the second one failed: starts nothing' '1 on 2 ' "$(ENDS=failure READS='two completed' switch off on)"
check 'its plan job is not there to read: starts nothing' '1 on 2 ' "$(NO_PLAN=1 READS='in_progress completed' switch off on)"
check 'its warnings cannot be read: starts nothing' '1 on 2 ' "$(NO_NOTES=1 READS='in_progress completed' switch off on)"
check 'the switch was turned off during the wait: starts nothing, and leaves it off' '1 off 2 ' \
  "$(TURNED_OFF=1 READS='in_progress completed' switch off on)"
check 'the wait has a limit: starts nothing, leaves the switch on, names the run' '1 on 60  1' \
  "$(READS=in_progress switch off on) $(grep -c '^Still running: https://github.com/dork-labs/dorkos/actions/runs/41$' "$tmp/out")"

check 'the switch cannot be read: changes nothing' '1  0  0' "$(switch '' on) $(grep -c 'variable set' "$tmp/log")"
check 'the switch cannot be set: starts nothing' '1 off 0 ' "$(SET_FAILS=1 switch off on)"
check 'the switch does not stick: starts nothing' '1 off 0 ' "$(SET_LOST=1 switch off on)"
check 'the runs cannot be read: starts nothing' '1 on 1 ' "$(READS=unreadable switch off on)"
check 'a failed dispatch is never tried again' "1 on 1 $W" "$(DISPATCH_FAILS=1 switch off on)"

check 'no argument: usage, and no call' '2 off 0  0' "$(switch off) $(grep -c . "$tmp/log")"
check 'off: usage, and no call' '2 off 0  0' "$(switch off off) $(grep -c . "$tmp/log")"
check 'an extra argument: usage, and no call' '2 off 0  0' "$(switch off on now) $(grep -c . "$tmp/log")"

echo "release-switch fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
