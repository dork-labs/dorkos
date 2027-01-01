#!/usr/bin/env bash
# Fixture suite for scripts/rolling-bisect-next.sh (Dec 1): ci-rolling-bisect.yml's
# `next` job waits for the bisect run it started and decides again, because a
# bisect run's completion wakes nothing and the schedule sweep had started 0
# times. A stubbed `gh` (GH=...) answers from fixture files that hooks change
# as the stubbed runs progress: on a dispatch, on a re-run, and on the n-th
# read of a run. Every read sleeps 0 seconds (ROLLING_BISECT_INTERVAL=0).
# The decision itself is pinned in scripts/test-rolling-bisect.sh, the sweep
# in scripts/test-rolling-bisect-sweep.sh. Needs bash, jq and perl.
#
#   bash scripts/test-rolling-bisect-wait.sh
set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
NEXT=$repo_root/scripts/rolling-bisect-next.sh
WFYML=$repo_root/.github/workflows/ci-rolling-bisect.yml
tmp=$(mktemp -d -t rolling-bisect-wait.XXXXXX)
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
G=9999999999999999999999999999999999999999
c() { printf '%040d' "$1"; } # merge i of the range, oldest first
H=$(c 2)

cat >"$tmp/gh" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$GH_LOG"
filter=.
args=("$@")
for ((i = 0; i < ${#args[@]}; i++)); do [ "${args[$i]}" = --jq ] && filter=${args[$((i + 1))]}; done
hook() { if [ -f "$FX/$1" ]; then bash "$FX/$1"; fi; }
case "$1 $2" in
  'workflow run')
    printf '%s\n' "$*" >>"$WRITES"
    hook "on-dispatch-$(sed -n 's/.*bisect_sha=\([0-9a-f]*\).*/\1/p' <<<"$*")"
    exit 0
    ;;
  'run rerun')
    [ ! -f "$FX/rerun-fails" ] || exit 1
    printf '%s\n' "$*" >>"$WRITES"
    hook "on-rerun-$3"
    exit 0
    ;;
esac
case "$*" in
  *"/actions/artifacts?name="*)
    f=artifacts-$(sed -n 's#.*/actions/artifacts?name=\([^&]*\).*#\1#p' <<<"$*")
    [ -f "$FX/$f" ] || f=artifacts-none
    ;;
  *"/actions/runs/"*"/jobs"*) f=jobs-$(sed -n 's#.*/actions/runs/\([0-9]*\)/jobs.*#\1#p' <<<"$*") ;;
  *"/actions/runs/"*)
    id=$(sed -n 's#.*/actions/runs/\([0-9]*\).*#\1#p' <<<"$*")
    # A wait's read of a run: counted, and its hook runs first.
    if [[ $filter == *'(.run_attempt)'* ]]; then
      n=$(($(cat "$FX/reads-$id" 2>/dev/null || echo 0) + 1))
      echo "$n" >"$FX/reads-$id"
      hook "after-$id-$n"
    fi
    f=run-$id
    ;;
  *"event=push"*) f=pushes ;;
  *"/workflows/test.yml/runs"*)
    # A dispatch listed one read late (lag), and runs only this listing shows.
    if [ -f "$FX/lag" ]; then
      if [ -f "$FX/lag.armed" ]; then
        bash "$FX/lag"
        rm -f "$FX/lag" "$FX/lag.armed"
      else : >"$FX/lag.armed"; fi
    fi
    f=bisects
    if [ -f "$FX/extra" ]; then
      jq -s '.[0].workflow_runs += .[1] | .[0]' "$FX/bisects" "$FX/extra" >"$FX/merged"
      f=merged
    fi
    ;;
  *"event=workflow_dispatch"*) f=bisects ;;
  *"/compare/"*"...main"*) f=compare-main ;;
  *"/compare/"*) f=compare ;;
  *"/commits/"*"/pulls"*) f=pulls-$(sed -n 's#.*/commits/\([0-9a-f]*\)/pulls.*#\1#p' <<<"$*") ;;
  *) echo "stub gh: unexpected $*" >&2; exit 1 ;;
esac
[ -f "$FX/$f" ] || { echo "stub gh: no fixture $f" >&2; exit 1; }
jq -rc "($filter) | if . == null then \"\" else . end" "$FX/$f"
EOF
# setp <id> <sha> <status> <conclusion> <attempt> [origin]: one bisect run of
# test.yml, in the dispatch listing and as a run; a failure fails test-shard.
cat >"$tmp/setp" <<'EOF'
#!/usr/bin/env bash
n=$(($(cat "$FX/clock" 2>/dev/null || echo 0) + 1))
echo "$n" >"$FX/clock"
r=$(jq -n --argjson id "$1" --arg sha "$2" --arg st "$3" --arg co "$4" --argjson a "$5" --argjson of "${6:-77}" --argjson n "$n" \
  '{id: $id, display_title: "bisect \($sha) for run \($of)", status: $st, conclusion: (if $co == "null" then null else $co end),
    run_attempt: $a, event: "workflow_dispatch", head_branch: "main", head_sha: "8888888888888888888888888888888888888888",
    path: ".github/workflows/test.yml", repository: {id: 42}, head_repository: {id: 42}, workflow_id: 9, name: "test",
    html_url: "https://example.invalid/run/\($id)", created_at: "2026-12-01T10:00:00Z", updated_at: (1764590400 + $n * 60 | todate)}')
echo "$r" >"$FX/run-$1"
jq --argjson r "$r" '.workflow_runs = ([.workflow_runs[] | select(.id != $r.id)] + [$r])' "$FX/bisects" >"$FX/b.tmp" &&
  mv "$FX/b.tmp" "$FX/bisects"
if [ "$4" = failure ]; then
  echo '{"jobs":[{"name":"test-shard (2/10)","conclusion":"failure"},{"name":"test","conclusion":"failure"}]}' >"$FX/jobs-$1"
fi
EOF
chmod +x "$tmp/gh" "$tmp/setp"
fx=$tmp/fx
ws=$tmp/ws
export GH="$tmp/gh" GH_LOG="$tmp/gh.log" WRITES="$tmp/writes" REPO=made-up/repo REPO_ID=42 FX=$fx SETP="$tmp/setp"
export ROLLING_BISECT_INTERVAL=0

# A fresh bisect: test.yml's push run 77 failed at H in test-shard, G (run 60)
# passed, three merges between (PRs 100-102), no bisect run yet.
fresh() {
  rm -rf "$fx" "$ws"
  mkdir -p "$fx" "$ws"
  : >"$WRITES"
  echo '{"total_count":0,"artifacts":[]}' >"$fx/artifacts-none"
  echo '{"workflow_runs":[]}' >"$fx/bisects"
  jq -n --arg h "$H" '{id: 77, run_attempt: 1, status: "completed", conclusion: "failure", event: "push", head_branch: "main",
    head_sha: $h, workflow_id: 9, name: "test", path: ".github/workflows/test.yml", repository: {id: 42},
    head_repository: {id: 42}, html_url: "https://example.invalid/run/77", display_title: "feat: merge 102 (#102)",
    created_at: "2026-12-01T05:00:00Z"}' >"$fx/run-77"
  jq -n --arg g "$G" --arg h "$H" '{workflow_runs: [
    {id: 60, head_sha: $g, status: "completed", conclusion: "success", run_attempt: 1, created_at: "2026-12-01T03:00:00Z"},
    {id: 77, head_sha: $h, status: "completed", conclusion: "failure", run_attempt: 1, created_at: "2026-12-01T05:00:00Z"}]}' >"$fx/pushes"
  echo '{"jobs":[{"name":"test-shard (3/10)","conclusion":"failure"},{"name":"test","conclusion":"failure"}]}' >"$fx/jobs-77"
  jq -n --arg g "$G" --arg a "$(c 0)" --arg b "$(c 1)" --arg h "$H" '{status: "ahead", commits: [
    {sha: $a, parents: [{sha: $g}], commit: {message: "feat: merge 100 (#100)"}},
    {sha: $b, parents: [{sha: $a}], commit: {message: "feat: merge 101 (#101)"}},
    {sha: $h, parents: [{sha: $b}], commit: {message: "feat: merge 102 (#102)"}}]}' >"$fx/compare"
  echo '{"files":[]}' >"$fx/compare-main"
  for i in 0 1 2; do echo "[{\"number\":$((100 + i)),\"merged_at\":\"2026-12-01T04:00:00Z\"}]" >"$fx/pulls-$(c $i)"; done
}
on() { # <hook-file> <setp args...>: the hook sets that run
  local f=$1
  shift
  printf '"$SETP" %s\n' "$*" >"$fx/$f"
}
# One job's `next` step: the script with the run id, at most <polls> reads, in
# the workspace, killed after 60 seconds so a loop that never stops fails a row.
step() { # <run-id> <polls>
  : >"$GH_LOG"
  : >"$ws/out"
  (cd "$ws" && ROLLING_BISECT_POLLS=$2 GITHUB_OUTPUT="$ws/out" perl -e 'alarm 60; exec @ARGV' bash "$NEXT" "$1" >"$tmp/log" 2>&1)
  rc=$?
}
last() { sed -n "s/^$1=//p" "$ws/out" | tail -n 1; }
count() { sed -n "s/^$1=//p" "$ws/out" | grep -c .; }
writes() { paste -sd'|' - <"$WRITES"; }
# The workflow's record step: uploads the newest record the step wrote.
upload() { echo '{"total_count":1}' >"$fx/artifacts-$(last record)"; }
reads() { cat "$fx/reads-$1" 2>/dev/null || echo 0; }
d() { echo "workflow run test.yml --repo made-up/repo --ref main -f bisect_sha=$1 -f bisect_of=77"; }

# --- wait, then advance: one job walks the whole bisect ---
fresh
on "on-dispatch-$H" 700 "$H" in_progress null 1
on after-700-2 700 "$H" completed failure 1
on "on-dispatch-$(c 0)" 701 "$(c 0)" in_progress null 1
on after-701-1 701 "$(c 0)" completed success 1
on "on-dispatch-$(c 1)" 702 "$(c 1)" in_progress null 1
on after-702-2 702 "$(c 1)" completed failure 1
# A re-run is read once at its old attempt (GitHub's lag), then runs again.
on after-702-4 702 "$(c 1)" in_progress null 2
on after-702-5 702 "$(c 1)" completed failure 2
# Another bisect's run in flight, of another origin: never waited for.
"$SETP" 699 3333333333333333333333333333333333333333 in_progress null 1 66
step 77 50
check 'one job: exits 0' 0 "$rc"
check 'one job: probe of H, midpoint, next midpoint, one re-run, in order' \
  "$(d "$H")|$(d "$(c 0)")|$(d "$(c 1)")|run rerun 702 --failed --repo made-up/repo" "$(writes)"
check 'one job: it ends on the culprit' "culprit $(c 1) 101" "$(last decision)"
check '... which report and revert read' "test https://example.invalid/run/77" "$(last workflow) $(last url)"
check '... recorded after the bisect run that decided it, at its new attempt' rolling-bisect-decided-702-2 "$(last record)"
check '... and the record holds the verdict' "culprit $(c 1) 101" "$(cat "$ws/decision.txt")"
check 'it decides again on the read after a bisect run finished' '2 1 5' "$(reads 700) $(reads 701) $(reads 702)"
check 'a re-run is waited for at its new attempt: re-run once' 1 "$(grep -c '^run rerun' "$WRITES")"
check 'a bisect run of another origin is never waited for' 0 "$(reads 699)"
check 'it says each decision' 5 "$(grep -c '^Decision: ' "$tmp/log")"

# --- the same finished bisect run, handled twice: one action ---
upload
: >"$WRITES"
step 702 5
check 'a later wake-up with the last bisect run: decided' 'decided 702-2' "$(last decision)"
check '... acts on nothing' '' "$(writes)"
check '... records nothing (the record step does not run)' 0 "$(count record)"
check '... waits for nothing: none in flight of run 77' 0 "$(grep -c '^Waiting' "$tmp/log")"
: >"$WRITES"
step 77 5
check 'and with the failed run: decided too, no write' 'decided 702-2|' "$(last decision)|$(writes)"

# --- THE CONTROL (Jan 1): one job tests G again before it names a merge ---
newyear() { # the first merge is red, G passed before
  fresh
  on "on-dispatch-$H" 710 "$H" in_progress null 1
  on after-710-1 710 "$H" completed failure 1
  on "on-dispatch-$(c 0)" 711 "$(c 0)" in_progress null 1
  on after-711-1 711 "$(c 0)" completed failure 1
  on after-711-2 711 "$(c 0)" completed failure 2
  on "on-dispatch-$G" 712 "$G" in_progress null 1
}
newyear
on after-712-1 712 "$G" completed failure 1
on after-712-2 712 "$G" completed failure 2
step 77 50
check 'control: G is dispatched last, and re-run once' \
  "$(d "$H")|$(d "$(c 0)")|run rerun 711 --failed --repo made-up/repo|$(d "$G")|run rerun 712 --failed --repo made-up/repo" "$(writes)"
check 'control: G fails now, so no merge is named' "inconclusive parent-fails-now $G" "$(last decision)"
check '... recorded after the control' rolling-bisect-decided-712-2 "$(last record)"
newyear
on after-712-1 712 "$G" completed success 1
step 77 50
check 'control: G passes now: the first merge is named' "culprit $(c 0) 100" "$(last decision)"
# The workflow passes that verdict, with the commit, to the alert that comments.
# shellcheck disable=SC2016 # the workflow's literal text
check 'report tells a person when no merge is the cause' 2 \
  "$(grep -cE '^ +(elif \[ "\$a" = parent-fails-now \]; then|bash scripts/after-merge-alert\.sh outside "\$ORIGIN" "\$parent" "\$WORKFLOW" "\$RUN_URL")$' "$WFYML")"

# --- the cap: the job ends green, the bisect stays resumable ---
fresh
on "on-dispatch-$H" 700 "$H" in_progress null 1
step 77 4
check 'cap: exits 0' 0 "$rc"
check 'cap: one dispatch' "$(d "$H")" "$(writes)"
check 'cap: every read counted: one to find the run, three to wait' 3 "$(reads 700)"
check 'cap: says so in one plain line' 1 "$(grep -c 'still running at the cap (4 reads): the next wake-up resumes it' "$tmp/log")"
check 'cap: no warning or error annotation' 0 "$(grep -c '^::' "$tmp/log")"
check 'cap: the dispatch is recorded' rolling-bisect-decided-77-1 "$(last record)"
check 'cap: report and revert do not run' "dispatch $H" "$(last decision)"

# A wake-up while the bisect run is still in flight takes over the wait, and
# acts once when it finishes; the same state again acts on nothing.
upload
: >"$WRITES"
on after-700-4 700 "$H" completed failure 1
on "on-dispatch-$(c 0)" 701 "$(c 0)" in_progress null 1
"$SETP" 799 3333333333333333333333333333333333333333 in_progress null 1 66
step 77 6
check 'a wake-up during the wait: decided, then waits for the same bisect run' 'decided 77-1' "$(sed -n 's/^decision=//p' "$ws/out" | head -n 1)"
check '... and dispatches once when it finishes' "$(d "$(c 0)")" "$(writes)"
check '... recording that decision only' 'rolling-bisect-decided-700-1 1' "$(last record) $(count record)"
upload
: >"$WRITES"
step 700 2
check 'the same finished bisect run again: decided, no write' 'decided 700-1|' "$(last decision)|$(writes)"
step 700 2
check '... and again' 'decided 700-1|' "$(last decision)|$(writes)"

# A cancelled wait (the job cancelled mid-wait; the record step still runs):
# only the dispatch it acted on is recorded, never the bisect run it waited
# for, so the next wake-up decides on that run once it finishes.
fresh
on "on-dispatch-$H" 700 "$H" in_progress null 1
: >"$GH_LOG"
: >"$ws/out"
(cd "$ws" && ROLLING_BISECT_POLLS=100000 ROLLING_BISECT_INTERVAL=0.05 GITHUB_OUTPUT="$ws/out" \
  exec bash "$NEXT" 77 >"$tmp/log" 2>&1) &
pid=$!
for _ in $(seq 100); do grep -q '^Waiting' "$tmp/log" 2>/dev/null && break; sleep 0.1; done
kill -TERM "$pid" 2>/dev/null
wait "$pid" 2>/dev/null
check 'a cancelled wait: only the dispatch it acted on is recorded' 'rolling-bisect-decided-77-1 1' "$(last record) $(count record)"
upload
: >"$WRITES"
"$SETP" 700 "$H" completed failure 1
on "on-dispatch-$(c 0)" 701 "$(c 0)" in_progress null 1
step 77 3
check '... and the next wake-up decides on the bisect run it waited for' "$(d "$(c 0)")" "$(writes)"

# --- a bisect run that fails, is cancelled or passes ---
for co in cancelled:bisect-run-cancelled success:head-passed-on-re-test; do
  fresh
  on "on-dispatch-$H" 700 "$H" in_progress null 1
  on after-700-1 700 "$H" completed "${co%%:*}" 1
  step 77 10
  check "a probe of H that ends ${co%%:*}: stops on the verdict" "inconclusive ${co#*:}|$(d "$H")" "$(last decision)|$(writes)"
  check "... recorded after that run" rolling-bisect-decided-700-1 "$(last record)"
done
fresh
on "on-dispatch-$H" 700 "$H" in_progress null 1
on after-700-1 700 "$H" completed failure 1
step 77 2
check 'a probe of H that fails: the bisect goes on to the midpoint' "$(d "$H")|$(d "$(c 0)")" "$(writes)"

# --- exactly the run the dispatch started ---
# Listed one read late, while an older run of the same title is listed.
fresh
jq -n --arg h "$H" '[{id: 690, display_title: "bisect \($h) for run 77", status: "completed", conclusion: "success",
  run_attempt: 1, event: "workflow_dispatch", head_branch: "main", path: ".github/workflows/test.yml",
  repository: {id: 42}, head_repository: {id: 42}, workflow_id: 9, updated_at: "2026-11-30T00:00:00Z"}]' >"$fx/extra"
printf '"$SETP" 700 %s in_progress null 1\n' "$H" >"$fx/lag-add"
echo "cp \"\$FX/lag-add\" \"\$FX/lag\"" >"$fx/on-dispatch-$H"
step 77 4
check 'the run the dispatch started is found though listed late' '0 2' "$(reads 690) $(reads 700)"
check '... never an older run of the same title' 0 "$(grep -c 'actions/runs/690' "$GH_LOG")"
rm "$fx/extra"
fresh
step 77 3
check 'a dispatched run never listed: the job ends at the cap, green' "0 $(d "$H")" "$rc $(writes)"
check '... says so' 1 "$(grep -c 'was not listed within the cap' "$tmp/log")"
fresh
"$SETP" 700 "$H" completed failure 1
"$SETP" 701 "$(c 0)" completed failure 1
: >"$fx/rerun-fails"
step 77 5
check 'a re-run that fails: exit 0, unrecorded, nothing waited for' "0 0 0" "$rc $(count record) $(grep -c '^Waiting' "$tmp/log")"
check '... and says so' 1 "$(grep -c '::warning::could not re-run 701' "$tmp/log")"

# --- rolling-bisect.sh probe: the run to wait for, by id ---
fresh
"$SETP" 700 "$H" completed failure 1
"$SETP" 701 "$(c 0)" in_progress null 1
"$SETP" 702 "$(c 1)" completed success 1
"$SETP" 703 "$(c 0)" in_progress null 1 66
probe() { bash "$repo_root/scripts/rolling-bisect.sh" probe "$@" 2>/dev/null; }
check 'probe: the newest run of this origin titled for the sha' 701 "$(probe test.yml 77 "$(c 0)")"
check 'probe: in any state' 702 "$(probe test.yml 77 "$(c 1)")"
check 'probe: without a sha, the newest of this origin in flight' 701 "$(probe test.yml 77)"
check 'probe: none of that origin' '' "$(probe test.yml 78)"
jq '.workflow_runs |= map(if .id == 701 then .path = ".github/workflows/other.yml" else . end)' "$fx/bisects" >"$fx/b2" &&
  mv "$fx/b2" "$fx/bisects"
check 'probe: a run of another workflow file is not a bisect run' '' "$(probe test.yml 77)"
probe other.yml 77 >/dev/null
check 'probe: only a rolling workflow' 2 "$?"
probe test.yml 77 abc >/dev/null
check 'probe: a sha must be 40 hex' 2 "$?"

"$NEXT" >/dev/null 2>&1
check 'no run id is a usage error' 2 "$?"
"$NEXT" '77; true' >/dev/null 2>&1
check 'a run id must be a number' 2 "$?"

# --- the workflow: the wait runs in next, under the timeout, backstops kept ---
yml() { awk -v j="  $1:" '$0 == j { s = 1; next } s && /^  [a-z]/ { exit } s' "$WFYML"; }
polls=$(sed -n 's/^POLLS=\${ROLLING_BISECT_POLLS:-\([0-9]*\)}$/\1/p' "$NEXT")
interval=$(sed -n 's/^INTERVAL=\${ROLLING_BISECT_INTERVAL:-\([0-9]*\)}$/\1/p' "$NEXT")
timeout=$(yml next | sed -n 's/^    timeout-minutes: \([0-9]*\)$/\1/p')
check 'the poll is once a minute' 60 "$interval"
check 'next times out at least 30 minutes after the cap' yes \
  "$([ -n "$polls" ] && [ -n "$timeout" ] && [ "$timeout" -ge $((polls * interval / 60 + 30)) ] && echo yes || echo no)"
check 'the job stays inside GitHub'"'"'s six-hour limit' yes "$([ "${timeout:-999}" -le 350 ] && echo yes || echo no)"
check 'next checks out the wait script' yes "$(grep -qx '            scripts/rolling-bisect-next.sh' <<<"$(yml next)" && echo yes || echo no)"
# shellcheck disable=SC2016 # literal GitHub expressions
check 'the record is uploaded whatever the step'"'"'s exit' yes \
  "$(grep -qxF "        if: always() && steps.decide.outputs.record != ''" <<<"$(yml next)" && echo yes || echo no)"
for t in '  workflow_run:' '  workflow_dispatch:' '  schedule:'; do
  check "the backstop stays: ${t%:}" 1 "$(grep -cx -- "$t" "$WFYML")"
done

echo "rolling-bisect wait fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
