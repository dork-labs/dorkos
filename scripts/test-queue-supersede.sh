#!/usr/bin/env bash
# Fixture suite for scripts/queue-supersede.sh, which cancels merge-queue
# builds GitHub has already thrown away (.github/workflows/queue-supersede.yml,
# DOR-5579).
#
# Both ways it can be wrong are pinned. Cancelling too little only wastes
# runners, as before. Cancelling too much ejects a live queue entry, so most
# cases below are runs that must be left alone: a live build, a merged one, a
# young one, another event's run (pull_request and push are never touched), a
# light workflow, and every read that fails.
#
#   bash scripts/test-queue-supersede.sh

set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SCRIPT=$repo_root/scripts/queue-supersede.sh

if ! command -v jq >/dev/null 2>&1; then
  echo "queue-supersede fixtures: needs jq on PATH" >&2
  exit 2
fi

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
pass=0
fail=0

check() {
  local name=$1 expected=$2 got=$3
  if [[ "$got" == "$expected" ]]; then
    pass=$((pass + 1))
  else
    fail=$((fail + 1))
    printf 'FAIL: %s\n  expected: %s\n  got:      %s\n' "$name" "$expected" "$got"
  fi
}

A=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
B=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
C=cccccccccccccccccccccccccccccccccccccccc
D=dddddddddddddddddddddddddddddddddddddddd
E=eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee
F=ffffffffffffffffffffffffffffffffffffffff
P=1111111111111111111111111111111111111111
Q=2222222222222222222222222222222222222222
# 2026-11-30T15:00:00Z; every run below is from 14:30 unless it says otherwise.
export NOW=1796050800
OLD=2026-11-30T14:30:00Z

run() { # run <id> <path> <branch> <head sha> [status] [event] [created]
  jq -n --argjson id "$1" --arg path ".github/workflows/$2" --arg b "$3" --arg sha "$4" \
    --arg st "${5:-in_progress}" --arg ev "${6:-merge_group}" --arg at "${7:-$OLD}" \
    '{id: $id, path: $path, head_branch: $b, head_sha: $sha, status: $st, event: $ev, created_at: $at}'
}
ref() { jq -n --arg r "refs/heads/$1" --arg s "$2" '{ref: $r, object: {sha: $s}}'; }

# The scene: PR 10's build is live; PR 11's build was thrown away when an entry
# ahead failed (its new build has a new parent); PR 12 was re-queued onto the
# same parent, so its branch name now belongs to a newer commit; PR 13's build
# merged (main fast-forwarded to it and its branch went).
q10=gh-readonly-queue/main/pr-10-$P
q11old=gh-readonly-queue/main/pr-11-$P
q11new=gh-readonly-queue/main/pr-11-$Q
q12=gh-readonly-queue/main/pr-12-$P
q13=gh-readonly-queue/main/pr-13-$P
{
  run 101 test.yml "$q10" "$A"
  run 102 browser-test.yml "$q11old" "$B"
  run 103 typecheck.yml "$q11new" "$C"
  run 104 test.yml "$q12" "$D" queued
  run 105 test.yml "$q13" "$E"
} | jq -s . >"$tmp/runs.json"
{
  ref "$q10" "$A"
  ref "$q11new" "$C"
  ref "$q12" "$F"
  ref gh-readonly-queue/main/pr-2174-$Q "$Q"
} | jq -s . >"$tmp/refs.json"
printf '%s\n' "$E" "$P" >"$tmp/main.txt"

stale() { bash "$SCRIPT" stale "$tmp/runs.json" "$tmp/refs.json" "$tmp/main.txt" 2>/dev/null; }

check 'the scene: a dead build and a moved one, nothing else' \
  "102 branch-gone .github/workflows/browser-test.yml $q11old
104 branch-moved .github/workflows/test.yml $q12" "$(stale)"

# --- what must never be cancelled -------------------------------------------

with_runs() { printf '%s\n' "$@" | jq -s . >"$tmp/runs.json"; }

with_runs "$(run 201 test.yml "$q11old" "$B" in_progress pull_request)"
check 'a pull_request run is never touched' '' "$(stale)"

with_runs "$(run 202 test.yml main "$B" in_progress push)" "$(run 203 browser-test.yml main "$B" in_progress schedule)"
check "main's rolling push run and the canary are never touched" '' "$(stale)"

with_runs "$(run 204 ci-build-cache.yml "$q11old" "$B")" "$(run 205 lint.yml "$q11old" "$B")"
check 'a workflow outside the heavy three is left to finish' '' "$(stale)"

with_runs "$(run 206 test.yml "$q11old" "$B" completed)"
check 'a finished run is not cancelled' '' "$(stale)"

with_runs "$(run 207 test.yml "$q11old" "$B" in_progress merge_group 2026-11-30T14:59:00Z)"
check 'a run younger than MIN_AGE is not judged' '' "$(stale)"
check '... but is once it is old enough' "207 branch-gone .github/workflows/test.yml $q11old" \
  "$(QUEUE_SUPERSEDE_MIN_AGE=30 bash "$SCRIPT" stale "$tmp/runs.json" "$tmp/refs.json" "$tmp/main.txt")"

with_runs "$(run 208 test.yml "$q13" "$E")"
check 'a merged build (head on main, branch gone) is finished, not dead' '' "$(stale)"

with_runs "$(run 209 test.yml gh-readonly-queue/release/v1/pr-11-$P "$B")" \
  "$(run 210 test.yml "gh-readonly-queue/main/pr-11-$P-x" "$B")" \
  "$(run 211 test.yml "$q11old" not-a-sha)"
check 'only main queue refs with a full head sha are judged' '' "$(stale)"

with_runs "$(run 212 test.yml "$q10" "$A")"
check 'a live build is never cancelled' '' "$(stale)"

# --- unreadable input judges nothing ----------------------------------------

with_runs "$(run 213 test.yml "$q11old" "$B")"
echo '{"message":"Bad credentials"}' >"$tmp/bad.json"
out=$(bash "$SCRIPT" stale "$tmp/runs.json" "$tmp/bad.json" "$tmp/main.txt" 2>/dev/null)
rc=$?
check 'refs that are not a list: nothing printed' '' "$out"
check '... exit 2' 2 "$rc"

out=$(bash "$SCRIPT" stale "$tmp/bad.json" "$tmp/refs.json" "$tmp/main.txt" 2>/dev/null)
rc=$?
check 'runs that are not a list: nothing printed' '' "$out"
check '... exit 2' 2 "$rc"

: >"$tmp/empty.txt"
out=$(bash "$SCRIPT" stale "$tmp/runs.json" "$tmp/refs.json" "$tmp/empty.txt" 2>/dev/null)
rc=$?
check "no main history (merged cannot be told from dead): nothing printed" '' "$out"
check '... exit 2' 2 "$rc"

# --- sweep against a stubbed gh ---------------------------------------------

fix=$tmp/fix
mkdir -p "$fix" "$tmp/bin"
cat >"$tmp/bin/gh" <<'EOF'
#!/usr/bin/env bash
# Answers queue-supersede.sh's reads from $FIX and logs every call.
[[ "$1" == api ]] || exit 9
shift
if [[ "$1" == -X ]]; then
  id=$(sed -E 's#.*/actions/runs/([0-9]+)/cancel$#\1#' <<<"$3")
  echo "POST-CANCEL $id" >>"$GH_LOG"
  [[ "${FAKE_FAIL:-}" == cancel ]] && { echo "gh: Cannot cancel a workflow run that is completed. (HTTP 409)" >&2; exit 1; }
  exit 0
fi
case "$1" in
  */actions/workflows/*/runs*)
    wf=$(sed -E 's#.*/workflows/([^/]+)/runs.*#\1#' <<<"$1")
    echo "RUNS $wf" >>"$GH_LOG"
    [[ "${FAKE_FAIL:-}" == runs ]] && { echo "gh: Server Error (HTTP 502)" >&2; exit 1; }
    jq --arg p ".github/workflows/$wf" '[.[] | select(.path == $p)]' "$FIX/runs.json"
    ;;
  */git/matching-refs/*)
    echo "REFS" >>"$GH_LOG"
    [[ "${FAKE_FAIL:-}" == refs ]] && { echo "gh: Server Error (HTTP 502)" >&2; exit 1; }
    cat "$FIX/refs.json"
    ;;
  */commits\?sha=main*)
    echo "MAIN" >>"$GH_LOG"
    cat "$FIX/main.txt"
    ;;
  */git/ref/heads/*)
    b=${1#*/git/ref/heads/}
    echo "RECHECK $b" >>"$GH_LOG"
    key=$(sed -E 's#.*/pr-([0-9]+)-.*#\1#' <<<"$b")
    answer=$(cat "$FIX/recheck-$key" 2>/dev/null || echo 404)
    case "$answer" in
      404) echo "gh: Not Found (HTTP 404)" >&2; exit 1 ;;
      502) echo "gh: Server Error (HTTP 502)" >&2; exit 1 ;;
      *) echo "$answer" ;;
    esac
    ;;
  *) echo "unexpected: $*" >>"$GH_LOG"; exit 9 ;;
esac
EOF
chmod +x "$tmp/bin/gh"

{
  run 101 test.yml "$q10" "$A"
  run 102 browser-test.yml "$q11old" "$B"
  run 104 test.yml "$q12" "$D" queued
} | jq -s . >"$fix/runs.json"
cp "$tmp/refs.json" "$fix/refs.json"
cp "$tmp/main.txt" "$fix/main.txt"
echo "$F" >"$fix/recheck-12"

sweep() {
  : >"$tmp/log"
  PATH="$tmp/bin:$PATH" GH_LOG=$tmp/log FIX=$fix REPO=o/r bash "$SCRIPT" sweep "$@" 2>/dev/null
}

out=$(sweep)
rc=$?
check 'sweep cancels the dead and the moved build' \
  "CANCEL 102 branch-gone .github/workflows/browser-test.yml $q11old
CANCEL 104 branch-moved .github/workflows/test.yml $q12" "$out"
check '... exit 0' 0 "$rc"
check '... runs are listed before refs, refs before main, each candidate re-read before its cancel' \
  "RUNS test.yml
RUNS browser-test.yml
RUNS typecheck.yml
REFS
MAIN
RECHECK $q11old
POST-CANCEL 102
RECHECK $q12
POST-CANCEL 104" "$(cat "$tmp/log")"

echo "$B" >"$fix/recheck-11"
out=$(sweep)
check 'a branch that is live again on its own re-read is kept' \
  "KEEP 102 live-on-recheck .github/workflows/browser-test.yml $q11old
CANCEL 104 branch-moved .github/workflows/test.yml $q12" "$out"
check '... and never cancelled' 0 "$(grep -c 'POST-CANCEL 102' "$tmp/log")"

echo 502 >"$fix/recheck-11"
out=$(sweep)
check 'a re-read that fails (not a 404) keeps the run' \
  "KEEP 102 could-not-recheck .github/workflows/browser-test.yml $q11old" "$(head -n 1 <<<"$out")"
check '... and never cancels it' 0 "$(grep -c 'POST-CANCEL 102' "$tmp/log")"
rm -f "$fix/recheck-11"

out=$(sweep --dry-run)
check '--dry-run says what it would cancel' \
  "WOULD-CANCEL 102 branch-gone .github/workflows/browser-test.yml $q11old
WOULD-CANCEL 104 branch-moved .github/workflows/test.yml $q12" "$out"
check '... and cancels nothing' 0 "$(grep -c POST-CANCEL "$tmp/log")"

out=$(FAKE_FAIL=cancel sweep)
check 'a refused cancel (it just finished) is reported, not fatal' \
  "KEEP 102 cancel-refused" "$(head -n 1 <<<"$out" | cut -d' ' -f1-3 | sed 's/(.*//')"

for what in runs refs; do
  out=$(FAKE_FAIL=$what sweep)
  rc=$?
  check "a failed $what listing cancels nothing" 0 "$(grep -c POST-CANCEL "$tmp/log")"
  check "... exit 1" 1 "$rc"
done

echo "queue-supersede fixtures: $pass passed, $fail failed"
[[ $fail -eq 0 ]]
