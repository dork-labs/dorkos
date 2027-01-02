#!/usr/bin/env bash
# Fixture suite for scripts/queue-ejection-wait.sh and the workflow that runs
# it, .github/workflows/queue-ejection.yml (DOR-5098). A stubbed `gh` (GH=...)
# answers the n-th read from the n-th line of a file, so each row is a queue
# seen over time. Every wait is 0 seconds. Needs bash and jq.
#
#   bash scripts/test-queue-ejection-wait.sh
set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SCRIPT=$repo_root/scripts/queue-ejection-wait.sh
WFDIR=$repo_root/.github/workflows
WFYML=$WFDIR/queue-ejection.yml
tmp=$(mktemp -d -t queue-ejection.XXXXXX)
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
yes_if() { if "$@" >/dev/null 2>&1; then echo yes; else echo no; fi; }

BASE=9999999999999999999999999999999999999999
SHA=1111111111111111111111111111111111111111
NEW=2222222222222222222222222222222222222222
BRANCH=gh-readonly-queue/main/pr-6559-$BASE

# The n-th read answers line n (the last line from then on): a pullRequest as
# GitHub returns it, or `fail` for a read that errors.
cat >"$tmp/gh" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$LOG"
filter=.
args=("$@")
for ((i = 0; i < ${#args[@]}; i++)); do [ "${args[$i]}" = --jq ] && filter=${args[$((i + 1))]}; done
n=$(($(cat "$READS" 2>/dev/null || echo 0) + 1))
echo "$n" >"$READS"
line=$(sed -n "${n}p" "$SEEN")
[ -n "$line" ] || line=$(tail -n 1 "$SEEN")
[ "$line" != fail ] || exit 1
jq -rc "$filter" <<<"{\"data\":{\"repository\":{\"pullRequest\":$line}}}"
STUB
chmod +x "$tmp/gh"
export GH="$tmp/gh" LOG="$tmp/log" READS="$tmp/reads" SEEN="$tmp/seen" REPO=made-up/repo EJECTION_INTERVAL=0
queued() { echo "{\"state\":\"OPEN\",\"mergeQueueEntry\":{\"headCommit\":{\"oid\":\"$1\"}}}"; }
OUT_OF_QUEUE='{"state":"OPEN","mergeQueueEntry":null}'
run() { # <polls> <line>...: the queue over time
  export EJECTION_POLLS=$1
  shift
  rm -f "$READS"
  : >"$LOG"
  printf '%s\n' "$@" >"$SEEN"
  out=$(bash "$SCRIPT" "$BRANCH" "$SHA" 2>&1)
  rc=$?
}
reads() { cat "$READS"; }

run 5 "$OUT_OF_QUEUE"
check 'already out: ejected on the first read' '0 ejected 1' "$rc $out $(reads)"
check 'it reads the pull request the branch names' yes "$(yes_if grep -q 'number=6559' "$LOG")"
check '... in this repository' 'yes yes' "$(yes_if grep -q 'owner=made-up' "$LOG") $(yes_if grep -q 'name=repo' "$LOG")"
# #6559, 2026-12-31: taken out only once the build ahead of it had ended.
run 9 "$(queued $SHA)" "$(queued $SHA)" "$(queued $SHA)" "$OUT_OF_QUEUE"
check 'still queued behind another build: waits, then ejected' 'ejected 4' "$out $(reads)"
run 9 "$(queued $SHA)" "$(queued $NEW)"
check 'GitHub built it again on another commit: this failure no longer counts' 'rebuilt 2' "$out $(reads)"
run 9 '{"state":"OPEN","mergeQueueEntry":{"headCommit":null}}' "$OUT_OF_QUEUE"
check 'an entry with no build yet: waits' 'ejected 2' "$out $(reads)"
run 9 "$(queued $SHA)" '{"state":"MERGED","mergeQueueEntry":null}'
check 'merged: nothing to put back' 'closed 2' "$out $(reads)"
run 9 '{"state":"CLOSED","mergeQueueEntry":null}'
check 'closed: nothing to put back' closed "$out"
run 9 fail fail "$OUT_OF_QUEUE"
check 'a read that fails is tried again' 'ejected 3' "$out $(reads)"
run 3 "$(queued $SHA)"
check 'never taken out: stops at the cap' '0 timeout 3' "$rc $out $(reads)"
run 2 fail
check 'nothing readable: the cap too, never ejected' '0 timeout' "$rc $out"
check 'it only reads' no "$(yes_if grep -qE 'mutation|--method|-X ' "$LOG")"

bad() { # <name> <args>...
  local name=$1
  shift
  bash "$SCRIPT" "$@" >/dev/null 2>&1
  check "usage error: $name" 2 "$?"
}
bad 'not a queue branch' main "$SHA"
bad 'no such number' "gh-readonly-queue/main/pr-0-$BASE" "$SHA"
bad 'shell text in the branch' "gh-readonly-queue/main/pr-7;x-$BASE" "$SHA"
bad 'text after the base commit' "$BRANCH-x" "$SHA"
bad 'another base branch' "gh-readonly-queue/release/pr-7-$BASE" "$SHA"
bad 'a short sha' "$BRANCH" abc
bad 'no sha' "$BRANCH"

# --- the workflow ---
# The workflows that hold a required check and run on a merge group, by the
# check's job id.
holders=$(for c in $(jq -r '.contexts[]' "$repo_root/ci/required-checks.json"); do
  n=0
  for f in "$WFDIR"/*.yml; do
    grep -q '^  merge_group:' "$f" && grep -qx "  $c:" "$f" || continue
    sed -n 's/^name: //p' "$f" | head -n 1
    n=$((n + 1))
  done
  [ "$n" -gt 0 ] || echo "no-workflow-for-$c"
done | sort -u)
listed=$(awk '/^    workflows:$/ { s = 1; next } s && /^      - / { print $2; next } s { exit }' "$WFYML" | sort -u)
check 'it starts from every workflow that holds a required check' "$holders" "$listed"
check 'only queue branches start it' 1 "$(grep -cxF "    branches: ['gh-readonly-queue/main/**']" "$WFYML")"
check 'only a failed queue build runs the job' 2 \
  "$(grep -cE "workflow_run.event == 'merge_group' &&|\[\"failure\",\"timed_out\",\"startup_failure\"\]" "$WFYML")"
check 'it holds no secret' 0 "$(grep -c 'secrets\.' "$WFYML")"
polls=$(sed -n 's/^POLLS=\${EJECTION_POLLS:-\([0-9]*\)}$/\1/p' "$SCRIPT")
interval=$(sed -n 's/^INTERVAL=\${EJECTION_INTERVAL:-\([0-9]*\)}$/\1/p' "$SCRIPT")
timeout=$(sed -n 's/^    timeout-minutes: \([0-9]*\)$/\1/p' "$WFYML")
check 'the job outlives the wait' yes \
  "$([ -n "$polls" ] && [ -n "$interval" ] && [ "${timeout:-0}" -ge $((polls * interval / 60 + 5)) ] && echo yes || echo no)"

# The step itself, read from the workflow, with the wait and gh stubbed.
step=$(awk '/^        run: \|$/ { s = 1; next } s { sub(/^          /, ""); print }' "$WFYML")
mkdir -p "$tmp/ws/scripts" "$tmp/bin"
cat >"$tmp/ws/scripts/queue-ejection-wait.sh" <<'STUB'
echo "$ANSWER"
STUB
cat >"$tmp/bin/gh" <<'STUB'
#!/usr/bin/env bash
echo "$*" >>"$LOG"
exit "${GH_RC:-0}"
STUB
chmod +x "$tmp/bin/gh"
act() { # <answer> [gh exit code]
  : >"$LOG"
  out=$(cd "$tmp/ws" && PATH="$tmp/bin:$PATH" ANSWER=$1 GH_RC=${2:-0} QUEUE_BRANCH=$BRANCH QUEUE_SHA=$SHA \
    DEFAULT_BRANCH=main bash -e -c "$step" 2>&1)
  rc=$?
}
SWEEP='workflow run queue-reentry.yml --repo made-up/repo --ref main'
act ejected
check 'ejected: one sweep, from main' "0 $SWEEP" "$rc $(cat "$LOG")"
for a in rebuilt closed; do
  act "$a"
  check "$a: no sweep" '0 ' "$rc $(cat "$LOG")"
done
act timeout
check 'timeout: sweeps anyway, with a warning' "0 $SWEEP 1" "$rc $(cat "$LOG") $(grep -c '^::warning::' <<<"$out")"
act ejected 1
check 'a dispatch that fails is a warning, never a red run' '0 1' "$rc $(grep -c '^::warning::.*could not start' <<<"$out")"

echo "queue-ejection-wait fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
