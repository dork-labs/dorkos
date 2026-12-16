#!/usr/bin/env bash
# shellcheck disable=SC2016 # the workflows' own ${{ }} text, matched literally
# Fixture suite for the `runs` check of scripts/release-watch.sh
# (scripts/release-watch-runs.sh). A stubbed gh answers each workflow's runs
# from a fixture file, applies the script's own --jq filter and logs every
# call. Needs bash and jq.
#
#   bash scripts/test-release-watch-runs.sh
set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SCRIPT=$repo_root/scripts/release-watch.sh
tmp=$(mktemp -d -t release-watch-runs-test.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
fx=$tmp/fx
pass=0
fail=0

cat >"$tmp/gh" <<'EOF'
#!/usr/bin/env bash
printf 'gh %s\n' "$*" >>"$LOG"
gh_jq() {
  jq -rc "($1
) | if . == null then \"\" else . end" "${@:2}"
}
filter=.
args=("$@")
for ((i = 0; i < ${#args[@]}; i++)); do
  [ "${args[$i]}" = --jq ] && filter=${args[$((i + 1))]}
done
case "$*" in
  *"--method"*) echo '{"number":900}' | gh_jq "$filter"; exit 0 ;;
  *"/actions/workflows/"*"/runs?"*) f=runs-$(sed -n 's#.*/actions/workflows/\([^/]*\)/runs?.*#\1#p' <<<"$*") ;;
  *"/issues?"*) f=issues ;;
  *"/labels/"*) f=label ;;
  *) echo "stub gh: unexpected $*" >&2; exit 1 ;;
esac
[ -f "$FX/$f" ] || exit 1
gh_jq "$filter" "$FX/$f"
EOF
chmod +x "$tmp/gh"
export GH="$tmp/gh" LOG="$tmp/log" FX=$fx REPO=made-up/repo
export PUBLISHED_AT=2026-12-16T10:00:00Z NOW=2026-12-16T12:00:00Z
unset RELEASE_WATCH_SURFACES GITHUB_REPOSITORY

V=0.154.0
FILES='publish-community.yml browser-native-release-artifact.yml publish-docker.yml desktop-release.yml update-homebrew.yml'
# A run object: <id> <status> <conclusion|-> <created-at> [title] [head-branch]
run_obj() {
  jq -cn --argjson id "$1" --arg s "$2" --arg c "$3" --arg at "$4" --arg t "${5:-x}" --arg b "${6:-main}" \
    '{id: $id, status: $s, conclusion: (if $c == "-" then null else $c end), created_at: $at, display_title: $t,
      head_branch: $b, html_url: "https://github.com/made-up/repo/actions/runs/\($id)"}'
}
runs() { # <file> [run objects...]
  local f=$1
  shift
  jq -s '{workflow_runs: .}' <<<"$(printf '%s\n' "$@")" >"$fx/runs-$f"
}
# Every surface with one successful run for V, tied to it the way the check
# ties it.
reset() {
  rm -rf "$fx"
  mkdir -p "$fx"
  echo '[]' >"$fx/issues"
  echo '{"name":"release-watch"}' >"$fx/label"
  runs publish-community.yml "$(run_obj 1 completed success 2026-12-16T09:00:00Z "v$V" "v$V")"
  runs browser-native-release-artifact.yml "$(run_obj 2 completed success 2026-12-16T09:05:00Z x "v$V")"
  runs publish-docker.yml "$(run_obj 3 completed success 2026-12-16T10:30:00Z "Publish Docker Image v$V")"
  runs desktop-release.yml "$(run_obj 4 completed success 2026-12-16T10:30:00Z "Desktop Release v$V")"
  runs update-homebrew.yml "$(run_obj 5 completed success 2026-12-16T11:30:00Z "Update Homebrew Formula v$V")"
}
out=""
rc=0
run() {
  : >"$LOG"
  out=$("$SCRIPT" "$@" 2>&1)
  rc=$?
}
check() {
  if [ "$2" = "$3" ]; then
    pass=$((pass + 1))
  else
    fail=$((fail + 1))
    printf 'FAIL  %s\n        expected: %s\n        actual:   %s\n        output:   %s\n' "$1" "$2" "$3" "$out" >&2
  fi
}
line() { grep -F "\"check\":\"runs/$1\"" <<<"$out"; }
status() { line "$1" | jq -r .status; }
has() { grep -qF -- "$2" <<<"$1" && echo yes || echo no; }

# --- the plan ----------------------------------------------------------------
run checks-plan
check 'checks-plan names the five surface runs' 'runs/community runs/browser-native runs/docker runs/desktop runs/homebrew' \
  "$(grep '^runs/' <<<"$out" | paste -sd' ' -)"

# --- every surface green -----------------------------------------------------
reset
run check runs "$V"
check 'all five runs succeeded: five passes' 'pass pass pass pass pass' "$(jq -r .status <<<"$out" | paste -sd' ' -)"
check 'check runs exits 0' 0 "$rc"
check 'a pass names the run' '{"check":"runs/community","status":"pass","detail":"publish-community.yml succeeded for v0.154.0: https://github.com/made-up/repo/actions/runs/1"}' "$(line community)"
check 'community: read as the tag push' yes "$(has "$(cat "$LOG")" "actions/workflows/publish-community.yml/runs?event=push&branch=v$V&per_page=20")"
check 'native artifact: read as a dispatch on the tag' yes "$(has "$(cat "$LOG")" "actions/workflows/browser-native-release-artifact.yml/runs?event=workflow_dispatch&branch=v$V&per_page=20")"
check 'docker: read as a dispatch on main' yes "$(has "$(cat "$LOG")" "actions/workflows/publish-docker.yml/runs?event=workflow_dispatch&branch=main&per_page=50")"

# --- failures ----------------------------------------------------------------
reset
runs publish-community.yml "$(run_obj 49690395707 completed failure 2026-12-16T09:00:00Z "v$V" "v$V")"
run check runs "$V"
check 'a failed community run: fail, with its link' '{"check":"runs/community","status":"fail","detail":"publish-community.yml for v0.154.0 ended failure: https://github.com/made-up/repo/actions/runs/49690395707"}' "$(line community)"
check 'the other surfaces still pass' 'pass pass pass pass' "$(grep -vF runs/community <<<"$out" | jq -r .status | paste -sd' ' -)"

for c in timed_out startup_failure; do
  reset
  runs publish-docker.yml "$(run_obj 9 completed "$c" 2026-12-16T10:30:00Z "Publish Docker Image v$V")"
  run check runs "$V"
  check "docker $c: fail" fail "$(status docker)"
done

# The newest run wins: a re-run that passed clears the failure (in either order).
reset
runs publish-community.yml "$(run_obj 11 completed success 2026-12-16T11:00:00Z "v$V" "v$V")" \
  "$(run_obj 10 completed failure 2026-12-16T09:00:00Z "v$V" "v$V")"
run check runs "$V"
check 'a failure, then a newer success: pass' pass "$(status community)"
reset
runs publish-community.yml "$(run_obj 10 completed success 2026-12-16T09:00:00Z "v$V" "v$V")" \
  "$(run_obj 11 completed failure 2026-12-16T11:00:00Z "v$V" "v$V")"
run check runs "$V"
check 'a success, then a newer failure: fail' fail "$(status community)"
# A re-run keeps its created_at: A failed, B failed, then A re-ran and passed.
reset
runs publish-docker.yml "$(run_obj 40 completed success 2026-12-16T10:30:00Z "Publish Docker Image v$V" | jq -c '.run_started_at = "2026-12-16T11:40:00Z"')" \
  "$(run_obj 41 completed failure 2026-12-16T11:00:00Z "Publish Docker Image v$V" | jq -c '.run_started_at = "2026-12-16T11:00:00Z"')"
run check runs "$V"
check 'A and B failed, A re-ran and passed later: pass' pass "$(status docker)"

# --- not tied to this version ------------------------------------------------
reset
runs desktop-release.yml "$(run_obj 20 completed failure 2026-12-16T10:30:00Z "Desktop Release v$V (rehearsal)")" \
  "$(run_obj 21 completed failure 2026-12-16T10:40:00Z "Desktop Release v0.153.0")"
run check runs "$V"
check 'a rehearsal or another version is not the run: no run yet, a skip' skip "$(status desktop)"
check 'no run yet says so' yes "$(has "$(line desktop)" "no desktop-release.yml run for v$V yet; within 180 min of the npm publish")"
reset
runs publish-community.yml "$(run_obj 22 completed failure 2026-12-16T09:00:00Z "v0.153.0" "v0.153.0")"
run check runs "$V"
check 'another tag'"'"'s community run is not the run' skip "$(status community)"
reset
runs browser-native-release-artifact.yml "$(run_obj 23 completed failure 2026-12-16T09:05:00Z x main)"
run check runs "$V"
check 'a native artifact run on main, not the tag, is not the run' yes "$(has "$(line browser-native)" '"status":"skip","detail":"no browser-native-release-artifact.yml run')"

# --- no run, in progress, cancelled, unreadable ------------------------------
reset
runs update-homebrew.yml
run check runs "$V"
check 'no run within the grace: skip' skip "$(status homebrew)"
NOW=2026-12-16T16:00:00Z run check runs "$V"
check 'no run past the grace, not daily: owed' owed "$(status homebrew)"
NOW=2026-12-16T16:00:00Z RELEASE_WATCH_SURFACES=daily run check runs "$V"
check 'no run past the grace, daily: fail' fail "$(status homebrew)"

reset
runs publish-docker.yml "$(run_obj 30 in_progress - 2026-12-16T11:50:00Z "Publish Docker Image v$V")"
run check runs "$V"
check 'a run in progress: skip' '{"check":"runs/docker","status":"skip","detail":"publish-docker.yml for v0.154.0 is in_progress: https://github.com/made-up/repo/actions/runs/30"}' "$(line docker)"

reset
runs browser-native-release-artifact.yml "$(run_obj 31 completed cancelled 2026-12-16T09:05:00Z x "v$V")"
run check runs "$V"
check 'a cancelled run: skip, with detail' yes "$(has "$(line browser-native)" '"status":"skip","detail":"browser-native-release-artifact.yml for v0.154.0 ended cancelled')"

reset
rm "$fx/runs-publish-docker.yml"
run check runs "$V"
check 'runs that cannot be read: skip' '{"check":"runs/docker","status":"skip","detail":"the publish-docker.yml runs could not be read"}' "$(line docker)"

reset
runs publish-docker.yml "$(run_obj 32 completed failure 2026-12-16T10:30:00Z "Publish Docker Image v$V" | jq -c '.html_url = "not a link"')"
run check runs "$V"
check 'a malformed run row: skip, never a fail' '{"check":"runs/docker","status":"skip","detail":"the publish-docker.yml runs could not be read"}' "$(line docker)"

# --- report: one issue for the group -----------------------------------------
reset
mkdir -p "$tmp/results"
runs publish-community.yml "$(run_obj 49690395707 completed failure 2026-12-16T09:00:00Z "v$V" "v$V")"
"$SCRIPT" check runs "$V" >"$tmp/results/runs.jsonl"
for id in $("$SCRIPT" checks-plan | grep -v '^runs/'); do
  jq -cn --arg c "$id" '{check: $c, status: (if $c == "issues" then "info" else "pass" end), detail: "ok"}'
done >"$tmp/results/a.jsonl"
run report "$tmp/results" "$V" https://example.invalid/run/5
check 'report: a failed run turns the watch red' 1 "$rc"
check 'report: opens one "runs fails" issue' 1 "$(grep -c 'issues -f title=Release watch: v0.154.0 runs fails' "$LOG")"
check 'report: the runs issue says to re-run' yes "$(has "$(cat "$LOG")" 'To fix: re-run the failed run linked above')"
check 'report: the runs issue offers no rollback' no "$(has "$(cat "$LOG")" 'action=rollback')"
# Past the grace with no native artifact run: the owed list says how to catch up.
NOW=2026-12-16T16:00:00Z
runs browser-native-release-artifact.yml
"$SCRIPT" check runs "$V" >"$tmp/results/runs.jsonl"
run report "$tmp/results" "$V" https://example.invalid/run/5
check 'report: the owed list names the native artifact dispatch' yes \
  "$(has "$(cat "$LOG")" "gh workflow run browser-native-release-artifact.yml --ref v$V")"
NOW=2026-12-16T12:00:00Z

# --- the titles the check reads are the ones the workflows set ---------------
wf=$repo_root/.github/workflows
check 'publish-docker.yml titles its run as the check reads it' yes \
  "$(has "$(cat "$wf/publish-docker.yml")" 'run-name: Publish Docker Image ${{ inputs.tag }}')"
check 'desktop-release.yml titles its run as the check reads it' yes \
  "$(has "$(cat "$wf/desktop-release.yml")" "run-name: Desktop Release \${{ inputs.tag }}\${{ (inputs.dry_run || !inputs.sign) && ' (rehearsal)' || '' }}")"
check 'update-homebrew.yml titles its run as the check reads it' yes \
  "$(has "$(cat "$wf/update-homebrew.yml")" 'run-name: Update Homebrew Formula ${{ inputs.tag }}')"
check 'publish-community.yml runs on the v* tag push' yes "$(has "$(cat "$wf/publish-community.yml")" "tags: ['v*']")"
for f in $FILES; do
  check "$f exists" yes "$([ -f "$wf/$f" ] && echo yes || echo no)"
done

echo "release-watch runs: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
