#!/usr/bin/env bash
# shellcheck disable=SC2016 # the shape checks look for literal expressions
# Fixture suite for .github/workflows/release-slot.yml (ledger 261229-124500).
# Runs the workflow's own step, as GitHub runs it, with a stubbed clock and
# `sleep`, and checks its shape. Needs bash.
#
#   bash scripts/test-release-slot.sh
set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
wf=$repo_root/.github/workflows/release-slot.yml
daily=$repo_root/.github/workflows/daily-release.yml
tmp=$(mktemp -d -t release-slot-test.XXXXXX)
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

step=$(awk '/^        run: \|$/ {on = 1; next} on {sub(/^          /, ""); print}' "$wf")
mkdir -p "$tmp/bin"
printf '#!/usr/bin/env bash\necho "$NOW_EPOCH"\n' >"$tmp/bin/date"
printf '#!/usr/bin/env bash\necho "$1" >>"$LOG"\n' >"$tmp/bin/sleep"
chmod +x "$tmp/bin/date" "$tmp/bin/sleep"

# waited <HH> <MM> <SS>: exit code, then the seconds slept, on 2026-12-29 UTC.
waited() {
  : >"$tmp/log"
  PATH="$tmp/bin:$PATH" LOG=$tmp/log NOW_EPOCH=$((1798502400 + 10#$1 * 3600 + 10#$2 * 60 + 10#$3)) \
    bash -c "$step" >/dev/null 2>&1
  echo "$? $(paste -sd' ' "$tmp/log")"
}
check 'the day before the window opens: ends at once' '0 ' "$(waited 06 19 59)"
check 'midnight: ends at once' '0 ' "$(waited 00 00 00)"
check 'the window opens: waits until 20 seconds past the slot' '0 20840' "$(waited 06 20 00)"
check 'an hour before' '0 3620' "$(waited 11 07 00)"
check 'one second before' '0 21' "$(waited 12 06 59)"
check 'at the slot: ends at once' '0 ' "$(waited 12 07 00)"
check 'late in the day: ends at once' '0 ' "$(waited 23 59 59)"

# The longest wait fits the job's time limit, and that fits GitHub's six hours.
limit=$(sed -n 's/^    timeout-minutes: //p' "$wf")
check 'the longest wait fits the time limit' yes "$([ $((limit * 60)) -gt $((20840 + 300)) ] && [ "$limit" -lt 360 ] && echo yes || echo no)"
# The slot is daily-release.yml's, and its end is one of that file's wakes.
check "the slot is daily-release.yml's cron" 1 "$(grep -c "^    - cron: '7 12 \* \* \*'$" "$daily")"
check "... and its due job's" 1 "$(grep -c 'timed-slot.sh due daily-release.yml 12:07)' "$daily")"
check 'its end wakes daily-release.yml' 1 "$(grep -cx '      - release-slot' "$daily")"

# The shape: nothing to steal, nothing to steer.
check 'only a push to main or the clock starts it' '  push:|    branches: [main]|  schedule:' \
  "$(awk '/^on:$/ {on = 1; next} on && /^[^ ]/ {exit} on && /^ +[a-z_]+:/' "$wf" | paste -sd'|' -)"
check 'no permission at all' 'permissions: {}' "$(grep -E '^ *(permissions:|[a-z-]+: (read|write)$)' "$wf" | paste -sd'|' -)"
check 'no secret, environment, action, checkout or expression' 0 "$(grep -cE 'secrets\.|environment:|uses:|\$\{\{' "$wf")"
check 'a new wait never cancels the one waiting' '  cancel-in-progress: false' "$(grep 'cancel-in-progress:' "$wf")"

echo "release-slot fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
