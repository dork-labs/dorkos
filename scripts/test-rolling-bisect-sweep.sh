#!/usr/bin/env bash
# Fixture suite for scripts/rolling-bisect.sh `sweep` and ci-rolling-bisect.yml's
# schedule (Dec 1): a bisect run's completion wakes nothing, so the schedule
# finds a bisect whose newest bisect run finished with no decision recorded,
# and resumes it through the same path as a manual dispatch with the run id.
# `sweep` runs against a stubbed `gh` (GH=...) that answers from fixture files
# and logs every call. The record and the two-ticks row of the decide step are
# pinned in scripts/test-rolling-bisect.sh. Needs bash and jq.
#
#   bash scripts/test-rolling-bisect-sweep.sh
set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SCRIPT=$repo_root/scripts/rolling-bisect.sh
WFYML=$repo_root/.github/workflows/ci-rolling-bisect.yml
tmp=$(mktemp -d -t rolling-bisect-sweep.XXXXXX)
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
H=2222222222222222222222222222222222222222

cat >"$tmp/gh" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$GH_LOG"
filter=.
args=("$@")
for ((i = 0; i < ${#args[@]}; i++)); do [ "${args[$i]}" = --jq ] && filter=${args[$((i + 1))]}; done
case "$*" in
  *"/actions/artifacts?name="*)
    f=artifacts-$(sed -n 's#.*/actions/artifacts?name=\([^&]*\).*#\1#p' <<<"$*")
    [ -f "$FX/$f" ] || f=artifacts-none
    ;;
  *"/actions/workflows/"*"/runs"*) f=dispatch-$(sed -n 's#.*/actions/workflows/\([^/]*\)/runs.*#\1#p' <<<"$*") ;;
  *"/compare/"*"...main"*)
    f=compare-$(sed -n 's#.*/compare/\([0-9a-f]*\)\.\.\.main.*#\1#p' <<<"$*")
    [ -f "$FX/$f" ] || f=compare-ahead
    ;;
  *"/actions/runs/"*) f=run-$(sed -n 's#.*/actions/runs/\([0-9]*\).*#\1#p' <<<"$*") ;;
  *) echo "stub gh: unexpected $*" >&2; exit 1 ;;
esac
[ -f "$FX/$f" ] || { echo "stub gh: no fixture $f" >&2; exit 1; }
jq -rc "($filter) | if . == null then \"\" else . end" "$FX/$f"
EOF
chmod +x "$tmp/gh"
fx=$tmp/fx
mkdir -p "$fx"
export GH="$tmp/gh" GH_LOG="$tmp/gh.log" REPO=made-up/repo REPO_ID=42 FX=$fx
echo '{"total_count":0,"artifacts":[]}' >"$fx/artifacts-none"
echo '{"status":"ahead"}' >"$fx/compare-ahead"
NOW=$(jq -n '"2026-12-01T12:00:00Z" | fromdateiso8601')
export NOW

# One workflow_dispatch run of <file> on main of this repository; jq edits after.
probe() { # id origin attempt status updated file [jq-edit]
  jq -n --argjson id "$1" --argjson of "$2" --argjson a "$3" --arg st "$4" --arg u "$5" --arg f "$6" --arg h "$H" \
    '{id: $id, display_title: "bisect \($h) for run \($of)", status: $st,
      conclusion: (if $st == "completed" then "failure" else null end), run_attempt: $a,
      event: "workflow_dispatch", head_branch: "main", head_sha: $h, path: ".github/workflows/\($f)",
      workflow_id: (if $f == "test.yml" then 9 else 8 end), repository: {id: 42}, head_repository: {id: 42},
      updated_at: $u}' | jq "${7:-.}"
}
listing() { # file probe-json...
  local f=$1
  shift
  if [ $# -eq 0 ]; then
    echo '{"workflow_runs":[]}' >"$fx/dispatch-$f"
  else
    jq -s '{workflow_runs: .}' "$@" >"$fx/dispatch-$f"
  fi
}
origin() { # id file [jq-edit]: a failed push run on main
  jq -n --argjson id "$1" --arg f "$2" \
    '{id: $id, run_attempt: 1, status: "completed", conclusion: "failure", event: "push", head_branch: "main",
      head_sha: "1111111111111111111111111111111111111111", workflow_id: (if $f == "test.yml" then 9 else 8 end),
      name: ($f | sub("\\.yml$"; "")), path: ".github/workflows/\($f)", head_repository: {id: 42},
      html_url: "https://example.invalid/run/\($id)", display_title: "feat: x", created_at: "2026-12-01T09:00:00Z"}' |
    jq "${3:-.}" >"$fx/run-$1"
}
empty() { listing browser-test.yml; listing test.yml; }
sweep() {
  : >"$GH_LOG"
  out=$("$SCRIPT" sweep 2>"$tmp/err")
  rc=$?
}
reads() { grep -c . "$GH_LOG"; }

origin 77 test.yml
origin 88 browser-test.yml

# --- nothing to do: quiet and cheap ---
empty
sweep
check 'nothing finished: prints nothing' '' "$out"
check '... exits 0' 0 "$rc"
check '... with one read per rolling workflow' 2 "$(reads)"
check '... and nothing on stderr' '' "$(cat "$tmp/err")"

# --- a bisect run finished and woke nothing ---
probe 603 77 1 completed 2026-12-01T11:50:00Z test.yml >"$tmp/p603"
listing test.yml "$tmp/p603"
listing browser-test.yml
sweep
check 'a finished bisect run with no decision is resumed' '603 9' "$out"
check 'the sweep makes no write call' no "$(grep -qE -- '--method|-X ' "$GH_LOG" && echo yes || echo no)"
check 'the run it bisects is read again' yes "$(grep -q 'actions/runs/77' "$GH_LOG" && echo yes || echo no)"
check 'its head is checked against main' yes "$(grep -q "compare/$H...main" "$GH_LOG" && echo yes || echo no)"

# The two-ticks row, on the sweep: the record is there, the next tick does nothing.
echo '{"total_count":1}' >"$fx/artifacts-rolling-bisect-decided-603-1"
sweep
check 'tick 2: the decision is recorded, so nothing is resumed' '' "$out"
check 'tick 2: two listings and one record read' 3 "$(reads)"
rm "$fx/artifacts-rolling-bisect-decided-603-1"

probe 604 77 1 in_progress 2026-12-01T11:55:00Z test.yml >"$tmp/p604"
listing test.yml "$tmp/p603" "$tmp/p604"
sweep
check 'a bisect run of the same run still in flight: nothing to resume' '' "$out"

probe 604 77 1 completed 2026-12-01T11:55:00Z test.yml >"$tmp/p604"
echo '{"total_count":1}' >"$fx/artifacts-rolling-bisect-decided-603-1"
listing test.yml "$tmp/p603" "$tmp/p604"
sweep
check 'the newest finished bisect run is the one resumed' '604 9' "$out"
probe 603 77 2 completed 2026-12-01T11:58:00Z test.yml >"$tmp/p603b"
listing test.yml "$tmp/p603b" "$tmp/p604"
sweep
check 'a bisect run re-run since is resumed at its new attempt' '603 9' "$out"
check '... keyed by that attempt' yes "$(grep -q 'name=rolling-bisect-decided-603-2' "$GH_LOG" && echo yes || echo no)"
rm "$fx/artifacts-rolling-bisect-decided-603-1"

probe 603 77 1 completed 2026-12-01T08:50:00Z test.yml >"$tmp/old"
listing test.yml "$tmp/old"
sweep
check 'a bisect run that finished over three hours ago is left alone' '' "$out"
check '... without a record read' 2 "$(reads)"

# --- found by path, repository, event and branch; never by the title alone ---
for edit in '.path = ".github/workflows/other.yml"' '.head_repository.id = 7' '.repository.id = 7' \
  '.event = "push"' '.head_branch = "feature"' '.display_title = "bisect \(.head_sha) for run 77 again"'; do
  probe 603 77 1 completed 2026-12-01T11:50:00Z test.yml "$edit" >"$tmp/p"
  listing test.yml "$tmp/p"
  sweep
  check "not a bisect run: $edit" '' "$out"
done
listing test.yml "$tmp/p603"
echo '{"status":"diverged"}' >"$fx/compare-$H"
sweep
check 'a bisect run whose head is not on main is left alone' '' "$out"
rm "$fx/compare-$H"

# --- the run it bisects: a failed push run on main of the same workflow ---
for edit in '.conclusion = "success"' '.event = "workflow_dispatch"' '.head_branch = "feature"' \
  '.workflow_id = 8' '.path = ".github/workflows/browser-test.yml"' '.head_repository.id = 7'; do
  origin 77 test.yml "$edit"
  sweep
  check "not a failed push run on main of the same workflow: $edit" '' "$out"
done
origin 77 test.yml '.conclusion = "timed_out"'
sweep
check 'a timed-out push run is a failure' '603 9' "$out"
origin 77 test.yml

# --- two bisects waiting: each gets a turn, one per tick ---
probe 901 88 1 completed 2026-12-01T11:40:00Z browser-test.yml >"$tmp/p901"
listing browser-test.yml "$tmp/p901"
picks=
for k in 0 1 2 3; do
  NOW=$((NOW + 900 * k)) sweep
  picks="$picks${out%% *} "
done
case "$picks" in '901 603 901 603 ' | '603 901 603 901 ') alt=yes ;; *) alt="no ($picks)" ;; esac
check 'two bisects waiting alternate, one per tick' yes "$alt"

rm "$fx/dispatch-test.yml"
sweep
check 'an unreadable listing: exit 2' 2 "$rc"
"$SCRIPT" sweep extra >/dev/null 2>&1
check 'sweep takes no arguments' 2 "$?"

# --- ci-rolling-bisect.yml's find step, schedule path, run with gh stubbed ---
step=$(awk '/- name: Find the run to decide after/ { s = 1 }
  s && /^        run: [|]$/ { r = 1; next }
  r && !/^          / && !/^$/ { exit }
  r' "$WFYML" | sed 's/^          //')
check 'the find step was read from ci-rolling-bisect.yml' yes "$(grep -q 'rolling-bisect.sh sweep' <<<"$step" && echo yes || echo no)"
mkdir -p "$tmp/ws/scripts" "$tmp/bin"
cp "$SCRIPT" "$tmp/ws/scripts/rolling-bisect.sh"
ln -sf "$tmp/gh" "$tmp/bin/gh"
listing test.yml "$tmp/p603"
listing browser-test.yml
: >"$tmp/ws/out"
msg=$(cd "$tmp/ws" && PATH="$tmp/bin:$PATH" GH=gh EVENT=schedule GITHUB_OUTPUT="$tmp/ws/out" bash -eo pipefail -c "$step" 2>&1)
check 'schedule: the step exits 0' 0 "$?"
check 'schedule: it passes the bisect run on to next, with its workflow' 'run_id=603 workflow_id=9' "$(paste -sd' ' "$tmp/ws/out")"
check 'schedule: one line says so' 'Resuming the bisect after run 603.' "$msg"
listing test.yml
: >"$tmp/ws/out"
msg=$(cd "$tmp/ws" && PATH="$tmp/bin:$PATH" GH=gh EVENT=schedule GITHUB_OUTPUT="$tmp/ws/out" bash -eo pipefail -c "$step" 2>&1)
check 'schedule, nothing to resume: the step is green' 0 "$?"
check '... says one line' 'No bisect to resume.' "$msg"
check '... and next does not run' '' "$(cat "$tmp/ws/out")"
: >"$tmp/ws/out"
(cd "$tmp/ws" && PATH="$tmp/bin:$PATH" GH=gh EVENT=workflow_dispatch INPUT_RUN_ID='77; true' GITHUB_OUTPUT="$tmp/ws/out" \
  bash -eo pipefail -c "$step") >/dev/null 2>&1
check 'a manual run_id that is not a run id fails' 1 "$?"
cp "$tmp/p603" "$fx/run-603"
: >"$tmp/ws/out"
(cd "$tmp/ws" && PATH="$tmp/bin:$PATH" GH=gh EVENT=workflow_dispatch INPUT_RUN_ID=603 GITHUB_OUTPUT="$tmp/ws/out" \
  bash -eo pipefail -c "$step") >/dev/null 2>&1
check 'a manual resume takes the same workflow concurrency group' 'run_id=603 workflow_id=9' "$(paste -sd' ' "$tmp/ws/out")"

# --- the workflow's shape: Security's conditions, held by the file ---
yml() { awk -v j="  $1:" '$0 == j { s = 1; next } s && /^  [a-z]/ { exit } s' "$WFYML"; }
names=$(sed -n 's/^    workflows: \[\(.*\)\]$/\1/p' "$WFYML" | tr -d ' ' | tr ',' '\n' | sed 's/$/.yml/' | sort | paste -sd' ' -)
files=$(sed -n "s/^ROLLING_FILES='\(.*\)'$/\1/p" "$SCRIPT" | tr ' ' '\n' | sort | paste -sd' ' -)
check 'ROLLING_FILES is ci-rolling-bisect.yml'"'"'s workflows:, as files' "$names" "$files"
for f in $files; do
  check "$f is named ${f%.yml}" "${f%.yml}" "$(sed -n 's/^name: //p' "$repo_root/.github/workflows/$f" | head -n 1)"
done
check 'the schedule is every 15 minutes, off the hour' yes "$(grep -qF -- "- cron: '4,19,34,49 * * * *'" "$WFYML" && echo yes || echo no)"
# shellcheck disable=SC2016 # literal GitHub expressions
{
  check 'a manual dispatch runs from the default branch only' yes \
    "$(grep -qF "github.ref == format('refs/heads/{0}', github.event.repository.default_branch)" <<<"$(yml find)" && echo yes || echo no)"
  check 'every path takes the workflow concurrency group' 'group: rolling-bisect-${{ needs.find.outputs.workflow_id }}' \
    "$(yml next | sed -n 's/^ *\(group: .*\)$/\1/p')"
  check 'next decides after the run find found' yes "$(grep -qF 'RUN_ID: ${{ needs.find.outputs.run_id }}' <<<"$(yml next)" && echo yes || echo no)"
  check 'the record is uploaded under the name decide gave' yes \
    "$(grep -qF 'name: ${{ steps.decide.outputs.record }}' <<<"$(yml next)" && echo yes || echo no)"
}
perms() { yml "$1" | awk '/^    permissions:$/ { p = 1; next } p && !/^      / { exit } p && !/^ *#/' | sed 's/^ *//' | sort | paste -sd' ' -; }
check 'find only reads' 'actions: read contents: read' "$(perms find)"
check 'next keeps the scopes it had' 'actions: write contents: read pull-requests: read' "$(perms next)"
check 'report and revert act only on a culprit or an inconclusive decision' 2 \
  "$(grep -cE "^    if: startsWith\(needs.next.outputs.decision, '(culprit|inconclusive) '\)" "$WFYML")"

echo "rolling-bisect sweep fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
