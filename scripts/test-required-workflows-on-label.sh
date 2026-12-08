#!/usr/bin/env bash
# Fixture suite: .github/workflows/required-workflows-on-label.yml re-runs the
# required workflows' runs on a pull request's head when a label they read
# changes (DOR-5242 follow-up). The step's run block is taken from the workflow
# and run against a stub gh, so the rows test the shipped text. With no
# argument it also runs every row on the `pull_request` fallback twin,
# required-workflows-on-label-pr.yml (Dec 6, ledger 261206-020000).
#
#   bash scripts/test-required-workflows-on-label.sh [workflow file]
set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
wf=${1:-$repo_root/.github/workflows/required-workflows-on-label.yml}
case "$(basename "$wf")" in
  required-workflows-on-label.yml) trigger=pull_request_target group=required-workflows-on-label ;;
  required-workflows-on-label-pr.yml) trigger=pull_request group=required-workflows-on-label-pr ;;
  *) echo "unknown workflow file: $wf" >&2; exit 2 ;;
esac
module=$repo_root/.github/scripts/required-workflow-runs.jq
pass=0 fail=0
check() { # name, expected, actual
  if [ "$2" = "$3" ]; then pass=$((pass + 1)); else
    fail=$((fail + 1)); printf 'FAIL  %s\n        expected: %s\n        actual:   %s\n' "$1" "$2" "$3" >&2
  fi
}
count() { grep -cE -- "$1" <<<"$2" || true; }

text=$(cat "$wf")
# shellcheck disable=SC2016 # literal workflow text
{
  # P4: the trigger and the label list, compared exactly.
  check "only $trigger labeled/unlabeled" '1 1' \
    "$(count "^  $trigger:\$" "$text") $(count '^    types: \[labeled, unlabeled\]$' "$text")"
  check 'no other trigger' 1 "$(count '^  [a-z_]+:$' "$(sed -n '/^on:/,/^permissions:/p' <<<"$text")")"
  check 'the label list is fixed and exact' 1 \
    "$(count "^    if: contains\(fromJSON\('\[\"hold\", \"requeue-ok\", \"security-reviewed\"\]'\), github\.event\.label\.name\)$" "$text")"
  # P2: actions: write only, at both levels; no secret, environment or app token.
  check 'permissions: actions write only, twice' '2 0' \
    "$(count '^ *actions: write$' "$text") $(count '^ *(contents|pull-requests|statuses|issues|id-token|checks|deployments): ' "$text")"
  check 'no secret, environment or app token' 0 "$(count 'secrets\.|environment:|create-github-app-token' "$text")"
  # P1: nothing checked out; no expression inside run; env is the token, repo and head sha only.
  check 'no checkout' 0 "$(count 'uses: ' "$text")"
  run_block=$(awk '/^        run: \|$/ {r = 1; next} r {print}' "$wf")
  check 'no expression in the run block' 0 "$(count '\$\{\{' "$run_block")"
  check 'env is the token, the repository and the head sha' \
    '          GH_TOKEN: ${{ github.token }}|          REPO: ${{ github.repository }}|          HEAD_SHA: ${{ github.event.pull_request.head.sha }}' \
    "$(awk '/^        env:$/ {e = 1; next} e && /^        run:/ {exit} e {print}' "$wf" | paste -sd'|' -)"
  check 'no PR-controlled field anywhere' 0 \
    "$(count 'label\.name\)?[^)]*\}\}|pull_request\.(title|body|head\.ref|user)|head_ref|label\.name \}\}' "$text")"
  # P5: per-PR concurrency, cancel in progress, held by the job and not the
  # workflow. Two labels back to back (#4927, Dec 1: security-reviewed, then
  # security-deep-reviewed a moment later): the second run's job is skipped by
  # its `if`, and a skipped job never joins a job-level group, so the first
  # run is not cancelled. A workflow-level group would cancel it.
  check 'concurrency per PR, cancel in progress, at the job' 2 \
    "$(count "^      group: $group-\\\$\\{\\{ github\\.event\\.pull_request\\.number \\}\\}\$"'|^      cancel-in-progress: true$' "$text")"
  check 'two labels back to back: no workflow-level concurrency' 0 "$(count '^concurrency:' "$text")"
  check '... the job holds it, after its label if' 'if concurrency' \
    "$(awk '/^  rerun:$/ {j = 1; next} j && /^    (if|concurrency):/ {sub(/:.*/, ""); gsub(/ /, ""); printf "%s ", $0} j && /^    runs-on:/ {exit}' "$wf" | sed 's/ $//')"
}

# The step, run on stubs.
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
sed 's/^          //' <<<"$run_block" >"$tmp/step.sh"
mkdir -p "$tmp/bin" "$tmp/fx"
cat >"$tmp/bin/gh" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$FX/calls"
case "$*" in
  "api repos/made-up/repo/contents/.github/scripts/required-workflow-runs.jq?ref=main --jq .content")
    [ -f "$FX/module" ] || exit 1; base64 <"$FX/module" ;;
  "api repos/made-up/repo/actions/runs?head_sha="*) [ -f "$FX/runs" ] || exit 1; cat "$FX/runs" ;;
  "api --method POST repos/made-up/repo/actions/runs/"*"/rerun") ;;
  *) echo "stub gh: unexpected $*" >&2; exit 1 ;;
esac
EOF
chmod +x "$tmp/bin/gh"
H=$(printf 'a%.0s' {1..40})
run_step() { # [head]
  : >"$tmp/fx/calls"
  (cd "$tmp" && PATH="$tmp/bin:$PATH" FX="$tmp/fx" RUNNER_TEMP="$tmp/rt" GH_TOKEN=t REPO=made-up/repo \
    HEAD_SHA="${1:-$H}" bash -e "$tmp/step.sh" >"$tmp/out" 2>&1)
  rc=$?
}
reruns() { grep -oE 'runs/[0-9]+/rerun' "$tmp/fx/calls" | grep -oE '[0-9]+' | sort -n | paste -sd' ' -; }
run() { # id workflow_id status created [head]
  printf '{"id":%s,"workflow_id":%s,"status":"%s","created_at":"%s","head_sha":"%s","name":"pr-gates"}' \
    "$1" "$2" "$3" "$4" "${5:-$H}"
}
runs() { printf '{"workflow_runs":[%s]}' "$(IFS=,; echo "$*")" >"$tmp/fx/runs"; }
cp "$module" "$tmp/fx/module"

# P3, P6: only fixed-set ids, the latest completed run of each. A fork's own
# workflow that calls itself pr-gates is another id and is never re-run.
runs "$(run 11 436948047 completed 2026-12-01T10:00:00Z)" "$(run 12 436948047 completed 2026-12-01T11:00:00Z)" \
  "$(run 21 436948046 completed 2026-12-01T10:00:00Z)" "$(run 31 999999999 completed 2026-12-01T10:00:00Z)"
run_step
check 'the latest completed run of each fixed-set id' '0|12 21' "$rc|$(reruns)"
check 'a run named pr-gates from another workflow id is never re-run' 0 "$(grep -c 'runs/31/rerun' "$tmp/fx/calls")"
# release-window reads no label: its old failed run is never re-run on a label
# (Dec 8, #5105: each re-run finished after the label and voided it).
runs "$(run 51 436948048 completed 2026-12-01T10:00:00Z)" "$(run 52 428197485 completed 2026-12-01T10:00:00Z)" \
  "$(run 21 436948046 completed 2026-12-01T10:00:00Z)"
run_step
check 'release-window is never re-run on a label' '0|21' "$rc|$(reruns)"
# A queued or in-progress run of an id leaves that id alone.
runs "$(run 12 436948047 completed 2026-12-01T11:00:00Z)" "$(run 13 436948047 in_progress 2026-12-01T12:00:00Z)" \
  "$(run 21 436948046 completed 2026-12-01T10:00:00Z)"
run_step
check 'an id with a run in progress is left alone' '21' "$(reruns)"
# A run on another commit is not this head's.
runs "$(run 41 436948047 completed 2026-12-01T10:00:00Z "$(printf 'b%.0s' {1..40})")"
run_step
check 'a run on another commit is not re-run' '' "$(reruns)"
# P1, P6: a head that is not a sha reaches no call at all.
run_step "x'; touch $tmp/pwned; '"
check 'a crafted head: no call, nothing run' '0|0|no' "$rc|$(wc -l <"$tmp/fx/calls" | tr -d ' ')|$([ -e "$tmp/pwned" ] && echo yes || echo no)"
# P6: a failed module read does nothing, with no fallback to names.
rm "$tmp/fx/module"
runs "$(run 12 436948047 completed 2026-12-01T11:00:00Z)"
run_step
check 'an unreadable module: nothing re-run, exit 0' '0|' "$rc|$(reruns)"
check 'and the runs are not even listed' 0 "$(grep -c 'actions/runs?head_sha' "$tmp/fx/calls")"
# A module whose ids are not numbers does nothing.
sed 's/436948047/"x"/' "$module" >"$tmp/fx/module"
runs "$(run 21 436948046 completed 2026-12-01T10:00:00Z)"
run_step
check 'a non-numeric id: nothing re-run' '0|' "$rc|$(reruns)"

echo "$(basename "$wf" .yml) fixtures: $pass passed, $fail failed"
if [ $# -eq 0 ]; then
  bash "$0" "$repo_root/.github/workflows/required-workflows-on-label-pr.yml" || fail=$((fail + 1))
fi
[ "$fail" -eq 0 ]
