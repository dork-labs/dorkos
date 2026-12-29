#!/usr/bin/env bash
# shellcheck disable=SC2016 # the shape checks look for literal expressions
# Fixture suite for .github/workflows/release-wake.yml (ledgers 261227-154500
# and 261229-130000).
# Runs the workflow's own step, as GitHub runs it, against a stubbed `gh` and
# `npm` that answer from counters and log every call. Needs bash and jq.
#
#   bash scripts/test-release-wake.sh
set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
wf=$repo_root/.github/workflows/release-wake.yml
tmp=$(mktemp -d -t release-wake-test.XXXXXX)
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

# RUN_ENDS: the conclusion the run ends with, from its third read on; empty: it
# never ends. NPM_AT: the npm read that first shows the version (0: never).
# WAITING_FOR: how many daily-release list reads show another run pending.
# DISPATCH_FAILS: how many dispatches fail first.
mkdir -p "$tmp/bin"
cat >"$tmp/bin/gh" <<'STUB'
#!/usr/bin/env bash
echo "gh $*" >>"$LOG"
case "$*" in
  'workflow run '*) [ "$(grep -c '^gh workflow run' "$LOG")" -gt "${DISPATCH_FAILS:-0}" ] ;;
  *'/actions/runs/77 '*)
    if [ -n "$RUN_ENDS" ] && [ "$(grep -c '/actions/runs/77 ' "$LOG")" -ge 3 ]; then s=completed c="\"$RUN_ENDS\""; else s=in_progress c=null; fi
    jq -rn "{status: \"$s\", conclusion: $c} | $4"
    ;;
  *'/pulls?state=closed&base=release/v0.142.0&head=made-up:release-commit/v0.142.0&'*)
    # Closed unmerged and look-alike PRs are always listed; the merged one from
    # the PR_AT-th read on (0: never).
    m=null
    if [ "${PR_AT:-0}" -gt 0 ] && [ "$(grep -c '/pulls?' "$LOG")" -ge "$PR_AT" ]; then m='"2026-12-29T12:39:11Z"'; fi
    jq -rn "[{merged_at: null, head: {ref: \"release-commit/v0.142.0\", repo: {full_name: \"made-up/repo\"}}},
      {merged_at: \"2026-12-29T12:00:00Z\", head: {ref: \"release-commit/v0.142.0\", repo: {full_name: \"made-up/fork\"}}},
      {merged_at: \"2026-12-29T12:00:00Z\", head: {ref: \"pick/x\", repo: {full_name: \"made-up/repo\"}}},
      {merged_at: \"2026-12-29T12:00:00Z\", head: {ref: \"release-commit/v0.142.0\", repo: null}},
      {merged_at: $m, head: {ref: \"release-commit/v0.142.0\", repo: {full_name: \"made-up/repo\"}}}] | $4"
    ;;
  *'/workflows/daily-release.yml/runs?'*)
    s=in_progress
    [ "$(grep -c '/workflows/daily-release.yml/runs' "$LOG")" -gt "${WAITING_FOR:-0}" ] || s=pending
    jq -rn "{workflow_runs: [{status: \"$s\", created_at: (now | todateiso8601)},
      {status: \"queued\", created_at: \"2026-01-01T00:00:00Z\"}, {status: \"completed\", created_at: (now | todateiso8601)}]} | $4"
    ;;
  *) exit 1 ;;
esac
STUB
cat >"$tmp/bin/npm" <<'STUB'
#!/usr/bin/env bash
echo "npm $*" >>"$LOG"
if [ "${NPM_AT:-1}" -gt 0 ] && [ "$(grep -c '^npm ' "$LOG")" -ge "${NPM_AT:-1}" ]; then echo 0.142.0; else echo 'npm error code E404' >&2; exit 1; fi
STUB
chmod +x "$tmp/bin/gh" "$tmp/bin/npm"

# woke <run id> <version> <wait_npm> [<wait_pr>]: exit code, npm reads, then each dispatch.
woke() {
  : >"$tmp/log"
  PATH="$tmp/bin:$PATH" LOG=$tmp/log RUN_ENDS=${RUN_ENDS-success} WAKE_POLL_SECONDS=0 WAKE_SETTLE_SECONDS=${SETTLE:-0} GH_TOKEN=t REPO=made-up/repo \
    RUN_ID=$1 VERSION=$2 WAIT_NPM=$3 WAIT_PR=${4-false} bash -c "$step" >"$tmp/out" 2>&1
  echo "$? $(grep -c '^npm ' "$tmp/log") $(sed -n 's/^gh workflow run //p' "$tmp/log" | paste -sd'|' -)"
}
W='daily-release.yml --repo made-up/repo --ref main -f action=advance'

check 'a finished run wakes the release once, with action=advance on main' "0 0 $W" "$(woke 77 0.142.0 false)"
check '... after it was seen to finish, never before' 3 "$(sed '/^gh workflow run/,$d' "$tmp/log" | grep -c '/actions/runs/77 ')"
check 'a failed run still wakes it' "0 0 $W" "$(RUN_ENDS=failure woke 77 0.142.0 false)"
check 'a publish waits until npm shows the version' "0 4 $W" "$(NPM_AT=4 woke 77 0.142.0 true)"
check '... asked as daily-release.sh facts asks' 'npm view dorkos@0.142.0 version' "$(grep '^npm ' "$tmp/log" | sort -u)"
check '... then lets its caches agree before it wakes' yes \
  "$(s=$SECONDS; SETTLE=2 woke 77 0.142.0 true >/dev/null; [ $((SECONDS - s)) -ge 2 ] && echo yes || echo no)"
check 'a failed publish does not wait for npm' "0 0 $W" "$(RUN_ENDS=failure woke 77 0.142.0 true)"
check 'npm never shows it: wakes anyway, and ends red' "1 130 $W 1" "$(NPM_AT=0 woke 77 0.142.0 true) $(grep -c '^::error::' "$tmp/out")"
check 'a run that never ends: wakes anyway, and ends red' "1 0 $W 1" "$(RUN_ENDS='' woke 77 0.142.0 true) $(grep -c '^::error::' "$tmp/out")"
check 'a pending daily-release run is not replaced: it waits its turn (an old dead one does not count)' "0 0 $W 5" \
  "$(WAITING_FOR=4 woke 77 0.142.0 false) $(grep -c '/workflows/daily-release.yml/runs' "$tmp/log")"
check '... and ends red, dispatching nothing, if it stays pending' '1 0  1' \
  "$(WAITING_FOR=999 woke 77 0.142.0 false) $(grep -c '^::error::' "$tmp/out")"
check 'a dispatch that fails is tried again' "0 0 $W|$W" "$(DISPATCH_FAILS=1 woke 77 0.142.0 false)"
check 'three failed dispatches fail the run' "1 0 $W|$W|$W" "$(DISPATCH_FAILS=9 woke 77 0.142.0 false)"

# wait_pr: the release PR's merge, in place of a run.
check 'a merged release PR wakes the release once' "0 0 $W" "$(PR_AT=3 woke '' 0.142.0 false true)"
check '... only after its own merge was seen, never for a closed, forked or other PR' 3 \
  "$(sed '/^gh workflow run/,$d' "$tmp/log" | grep -c '/pulls?')"
check '... and reads no other run' 0 "$(grep -c '/actions/runs/' "$tmp/log")"
check 'a release PR that never merges: wakes anyway, and ends red' "1 0 $W 1 360" \
  "$(PR_AT=0 woke '' 0.142.0 false true) $(grep -c '^::error::' "$tmp/out") $(grep -c '/pulls?' "$tmp/log")"
check 'a merged release PR still waits its turn behind a pending daily-release run' "0 0 $W 5" \
  "$(PR_AT=1 WAITING_FOR=4 woke '' 0.142.0 false true) $(grep -c '/workflows/daily-release.yml/runs' "$tmp/log")"

# Bad inputs: refused before any call, and never echoed.
while IFS='|' read -r id version npm pr; do
  check "refused before any read: $id $version $npm $pr" '1 0  0 0' \
    "$(woke "$id" "$version" "$npm" "$pr") $(grep -c . "$tmp/log") $(grep -c 'evil' "$tmp/out")"
done <<'BAD'
|0.142.0|false|false
077|0.142.0|false|false
77/../evil|0.142.0|false|false
77|v0.142.0|false|false
77|0.142.0-evil|false|false
77|0.142.0|evil|false
|0.142.0|false|evil
|0.142.0|false|
77|0.142.0|false|true
|0.142.0|true|true
|0.142.0&evil|false|true
BAD

# The workflow's shape: least permissions, main only, inputs through env only.
check 'only a dispatch starts it' '  workflow_dispatch:' "$(awk '/^on:$/ {on = 1; next} on && /^[^ ]/ {exit} on && /^  [a-z_]+:/' "$wf")"
check 'no permission but actions: write and reading pull requests' \
  'permissions: {}|    permissions:|      actions: write|      pull-requests: read' \
  "$(grep -E '^ *(permissions:|[a-z-]+: (read|write)$)' "$wf" | paste -sd'|' -)"
check "main's copy only" "    if: github.ref == 'refs/heads/main'" "$(grep '^    if:' "$wf")"
check 'no secret, environment, action or checkout' 0 "$(grep -cE 'secrets\.|environment:|uses:' "$wf")"
check 'no expression inside the run block' 0 "$(grep -c '\${{' <<<"$step")"

echo "release-wake fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
