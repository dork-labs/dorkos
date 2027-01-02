#!/usr/bin/env bash
# Fixture suite for scripts/auto-revert.sh (DOR-5122). `decide` is pure; `facts`
# runs against a stubbed `gh` (GH=...) that answers from fixture files and logs
# every call; `revert` runs in a throwaway git repo with a bare origin. Needs
# bash, git and jq.
#
#   bash scripts/test-auto-revert.sh
set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SCRIPT=$repo_root/scripts/auto-revert.sh
tmp=$(mktemp -d -t auto-revert-test.XXXXXX)
trap 'rm -rf "$tmp"' EXIT

# Run as an agent shell does (DOR-3456): DorkOS sets safe.bareRepository=explicit
# for agent turns, which refuses `git -C <bare repo>`. Reading the bare origin
# goes through `--git-dir` instead, and this setting is added here (appended, so
# whatever the shell already sets stays) so CI fails the same way a local verify
# did if a `git -C` on the bare origin comes back.
n=${GIT_CONFIG_COUNT:-0}
export "GIT_CONFIG_KEY_$n=safe.bareRepository" "GIT_CONFIG_VALUE_$n=explicit"
export GIT_CONFIG_COUNT=$((n + 1))
pass=0
fail=0
S=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
P=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb

out=""
rc=0
check() {
  if [ "$2" = "$3" ]; then
    pass=$((pass + 1))
  else
    fail=$((fail + 1))
    printf 'FAIL  %s\n        expected: %s\n        actual:   %s\n' "$1" "$2" "$3" >&2
  fi
}
# base facts, then jq edits
d() {
  jq -n --arg s "$S" '{attempt: 2, conclusion: "failure", event: "push", branch: "main", sha: $s,
    subject: "fix(x): a thing (#12)", pr: 12, parentSha: "'"$P"'", parentRun: 66, parentStatus: "completed",
    parentConclusion: "success", parentFresh: true, mainHead: $s, revertOpen: false}' |
    jq "${1:-.}" >"$tmp/f.json"
  out=$("$SCRIPT" decide "$tmp/f.json" 2>&1)
  rc=$?
}

d
check 'second failure, parent green again, main still here: revert' "revert $S 12" "$out"
d '.attempt = 1 | .parentFresh = false'
check 'first failure: re-run it once, and the parent with it' 'rerun 66' "$out"
d '.attempt = 1 | .parentFresh = false | .mainHead = "cccccccccccccccccccccccccccccccccccccccc"'
check 'first failure, main moved on: the parent is left alone' rerun "$out"
# THE CONTROL: the parent's old pass is no proof (Jan 1).
d '.parentFresh = false'
check 'the parent passed before the failure only: test it again' 'retest 66' "$out"
d '.parentStatus = "in_progress" | .parentConclusion = "none"'
check 'the parent re-run is still going: wait' 'wait 66' "$out"
d '.parentConclusion = "failure"'
check 'the parent fails now too: nobody is blamed' "outside $P" "$out"
d '.parentConclusion = "timed_out"'
check 'a parent that times out now fails now' "outside $P" "$out"
d '.parentConclusion = "cancelled"'
check 'a cancelled re-test proves nothing: no revert' 'skip parent-not-retested' "$out"
d '.parentFresh = false | .mainHead = "cccccccccccccccccccccccccccccccccccccccc"'
check 'main moved on: no re-test is asked for' 'skip main-moved-on' "$out"
d '.conclusion = "timed_out"'
check 'a timeout counts as a failure' "revert $S 12" "$out"
d '.conclusion = "success"'
check 'a pass does nothing' 'skip not-a-failure' "$out"
d '.conclusion = "cancelled"'
check 'a cancel does nothing' 'skip not-a-failure' "$out"
d '.subject = "chore(release): v0.142.0 (#4200)"'
check 'never the release commit' 'skip release-commit' "$out"
d '.subject = "chore(release): v0.142.0 (#4200)" | .attempt = 1'
check 'not even a re-run for the release commit' 'skip release-commit' "$out"
d '.subject = "Revert \"fix(x): a thing (#12)\""'
check 'never a revert of a revert' 'skip revert-commit' "$out"
d '.parentFresh = false | .parentConclusion = "failure"'
check 'red before this merge: not its fault' 'skip red-before-this-merge' "$out"
d '.parentFresh = false | .parentRun = null | .parentConclusion = "none"'
check 'parent never ran: no proof' 'skip red-before-this-merge' "$out"
d '.pr = 0'
check 'no merged PR: skip' 'skip no-merged-pr' "$out"
d '.mainHead = "cccccccccccccccccccccccccccccccccccccccc"'
check 'main moved on: skip (alerts still go out)' 'skip main-moved-on' "$out"
d '.revertOpen = true'
check 'a revert already open: skip' 'skip revert-already-open' "$out"
d '.event = "merge_group"'
check 'only pushes count' 'skip not-a-push-to-main' "$out"
d '.branch = "release/v1"'
check 'only main counts' 'skip not-a-push-to-main' "$out"
d '.sha = "abc"'
check 'a bad sha is skipped' 'skip bad-sha' "$out"

# A ROLLING run (one run for several merges) is ci-rolling-bisect.yml's from its
# first failure: never re-run here (a re-run of an old push run would join
# its workflow's `gate` concurrency group and cancel, or be cancelled by, a
# newer push run), never reverted here. Nov 25, 7878dda.
d '.workflow = "browser-test" | .rolling = true | .attempt = 1 | .parentConclusion = "none"'
check 'rolling, attempt 1, parent never ran: skip, no re-run' 'skip rolling' "$out"
d '.workflow = "browser-test" | .rolling = true | .attempt = 1 | .parentConclusion = "failure"'
check 'rolling, attempt 1, parent red: skip, no re-run' 'skip rolling' "$out"
d '.rolling = true | .attempt = 1'
check 'rolling, attempt 1, green parent: still no re-run' 'skip rolling' "$out"
d '.rolling = true'
check 'rolling, attempt 2, green parent: no revert here (the bisect names it)' 'skip rolling' "$out"
d '.rolling = true | .conclusion = "cancelled"'
check 'rolling, a cancel does nothing' 'skip not-a-failure' "$out"
d '.rolling = true | .event = "workflow_dispatch"'
check 'rolling, a bisect (dispatch) run is not a push' 'skip not-a-push-to-main' "$out"
d '.rolling = false | .attempt = 1 | .parentFresh = false'
check 'not rolling, attempt 1, green parent: re-run once' 'rerun 66' "$out"
d '.rolling = false | .attempt = 1 | .parentFresh = false | .parentConclusion = "none"'
check 'not rolling, attempt 1, parent never ran: skip, no re-run (as before)' 'skip red-before-this-merge' "$out"
d '.rolling = false | .attempt = 1 | .parentFresh = false | .parentConclusion = "failure"'
check 'not rolling, attempt 1, parent red: skip, no re-run (as before)' 'skip red-before-this-merge' "$out"
echo 'not json' >"$tmp/f.json"
out=$("$SCRIPT" decide "$tmp/f.json" 2>&1)
rc=$?
check 'unreadable facts: exit 2' 2 "$rc"

# --- facts, through a stubbed gh ---
cat >"$tmp/gh" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$GH_LOG"
# Print a --jq result the way gh does: a string raw, a null as an empty line
# (`jq -r` alone prints "null"), anything else as compact JSON.
gh_jq() {
  jq -rc "($1
) | if . == null then \"\" else . end" "${@:2}"
}
filter=.
args=("$@")
for ((i = 0; i < ${#args[@]}; i++)); do [ "${args[$i]}" = --jq ] && filter=${args[$((i + 1))]}; done
case "$*" in
  *"--method POST"*"/rerun"*) [ ! -f "$FX/refuse" ] || exit 1; exit 0 ;;
  *"/actions/runs/77/attempts/1"*) f=first ;;
  *"/actions/runs/77"*) f=run ;;
  *"/commits/main"*) f=main ;;
  *"/commits/"*"/pulls"*) f=pulls ;;
  *"/commits/"*) f=commit ;;
  *"/actions/workflows/"*)
    # A file wfruns-<n> answers the n-th read and every one after it.
    f=wfruns
    n=$(grep -c "/actions/workflows/" "$GH_LOG")
    for ((i = 1; i <= n; i++)); do [ ! -f "$FX/wfruns-$i" ] || f=wfruns-$i; done
    ;;
  *"/pulls?"*) f=open ;;
  *) exit 1 ;;
esac
gh_jq "$filter" "$FX/$f"
EOF
chmod +x "$tmp/gh"
mkdir -p "$tmp/fx"
export GH="$tmp/gh" GH_LOG="$tmp/gh.log" REPO=made-up/repo FX=$tmp/fx
echo "{\"run_attempt\":2,\"conclusion\":\"failure\",\"event\":\"push\",\"head_branch\":\"main\",\"head_sha\":\"$S\",\"workflow_id\":5,\"name\":\"db-check\"}" >"$tmp/fx/run"
printf "%s\n" "{\"parents\":[{\"sha\":\"$P\"}],\"commit\":{\"message\":\"fix(x): a thing (#12)\\n\\nbody\"}}" >"$tmp/fx/commit"
echo '[{"number":12,"merged_at":"2026-11-23T10:00:00Z"}]' >"$tmp/fx/pulls"
echo '{"updated_at":"2026-11-23T10:00:00Z"}' >"$tmp/fx/first"
# The parent's run: <attempt> <status> <conclusion> <started>, after an older run of the same commit.
prun() {
  jq -n --argjson a "$1" --arg s "$2" --arg c "$3" --arg t "$4" '{workflow_runs: [
    {id: 65, run_attempt: 1, status: "completed", conclusion: "failure", run_started_at: "2026-11-23T08:00:00Z"},
    {id: 66, run_attempt: $a, status: $s, conclusion: (if $c == "" then null else $c end), run_started_at: $t}]}'
}
prun 2 completed success 2026-11-23T10:05:00Z >"$tmp/fx/wfruns"
echo "{\"sha\":\"$S\"}" >"$tmp/fx/main"
echo '[]' >"$tmp/fx/open"
: >"$GH_LOG"
"$SCRIPT" facts 77 >"$tmp/facts.json" 2>"$tmp/err"
check 'facts exits 0' 0 "$?"
out=$("$SCRIPT" decide "$tmp/facts.json")
check 'facts feed decide end to end' "revert $S 12" "$out"
check 'the parent newest run wins' '66 success true' "$(jq -r '"\(.parentRun) \(.parentConclusion) \(.parentFresh)"' "$tmp/facts.json")"
check 'the subject is the first line only' 'fix(x): a thing (#12)' "$(jq -r .subject "$tmp/facts.json")"
check 'it reads the parent runs of the same workflow' yes "$(grep -qF "workflows/5/runs?head_sha=$P&event=push" "$GH_LOG" && echo yes || echo no)"
check 'facts makes no write call' no "$(grep -qE -- '--method|-X ' "$GH_LOG" && echo yes || echo no)"
for c in '1 completed success 2026-11-23T10:05:00Z' '2 completed success 2026-11-23T09:59:00Z'; do
  # shellcheck disable=SC2086
  prun $c >"$tmp/fx/wfruns"
  "$SCRIPT" facts 77 >"$tmp/old.json" 2>"$tmp/err"
  check "a parent pass that is no re-test after the failure is not fresh ($c)" 'retest 66' "$("$SCRIPT" decide "$tmp/old.json")"
done
check 'facts names the workflow' db-check "$(jq -r .workflow "$tmp/facts.json")"
check 'a non-rolling workflow is not rolling' false "$(jq -r .rolling "$tmp/facts.json")"
# --- settle: the re-runs, and the wait for the parent's ---
st() {
  : >"$GH_LOG"
  out=$(WAIT_SLEEP=0 WAIT_READS=${READS:-6} "$SCRIPT" settle 77 2>"$tmp/err")
  rc=$?
}
posts() { grep -- '--method POST' "$GH_LOG" | sed 's#.*/actions/runs/##' | paste -sd' ' -; }
OLD='1 completed success 2026-11-23T09:00:00Z'
# shellcheck disable=SC2086
prun $OLD >"$tmp/fx/wfruns"
cp "$tmp/fx/run" "$tmp/fx/run.a2"
jq '.run_attempt = 1' "$tmp/fx/run.a2" >"$tmp/fx/run"
st
check 'settle, first failure: answers at once' 'rerun 66' "$out"
check 'settle, first failure: re-runs the failed jobs, then the parent' '77/rerun-failed-jobs 66/rerun' "$(posts)"
cp "$tmp/fx/run.a2" "$tmp/fx/run"
prun 2 completed success 2026-11-23T10:05:00Z >"$tmp/fx/wfruns"
st
check 'settle, the parent is already green again: revert' "revert $S 12" "$out"
check 'settle: and asks for nothing' '' "$(posts)"
# The parent was not re-run with it: asked once (the list trails), waited for, then decided.
# shellcheck disable=SC2086
prun $OLD >"$tmp/fx/wfruns"
prun 2 in_progress '' 2026-11-23T10:30:00Z >"$tmp/fx/wfruns-3"
prun 2 completed success 2026-11-23T10:30:00Z >"$tmp/fx/wfruns-5"
st
check 'settle waits for the parent: revert' "revert $S 12" "$out"
check 'settle asks for the re-test once' 66/rerun "$(posts)"
check 'settle prints the decision alone' 1 "$(wc -l <<<"$out" | tr -d ' ')"
# New Year: it passed before, and fails now.
prun 2 completed failure 2026-11-23T10:30:00Z >"$tmp/fx/wfruns-5"
st
check 'settle, New Year: the parent fails now too, no revert' "outside $P" "$out"
READS=4 st
check 'settle, no answer in time: no revert' 'skip parent-retest-timed-out' "$out"
rm "$tmp/fx/wfruns-3" "$tmp/fx/wfruns-5"
touch "$tmp/fx/refuse"
st
check 'settle, GitHub refuses the re-test: no revert' 'skip parent-not-retested' "$out"
rm "$tmp/fx/refuse"
mv "$tmp/fx/first" "$tmp/fx/first.off"
st
check 'settle, unreadable five times in a row: exit 2, no decision' '2 ' "$rc $out"
mv "$tmp/fx/first.off" "$tmp/fx/first"
"$SCRIPT" settle x >/dev/null 2>&1
check 'settle: a bad run id is a usage error' 2 "$?"
# The Nov 25 shape end to end: browser-test, attempt 1, the parent never ran.
jq '.run_attempt = 1 | .name = "browser-test"' "$tmp/fx/run" >"$tmp/fx/run.new" && mv "$tmp/fx/run.new" "$tmp/fx/run"
echo '{"workflow_runs":[]}' >"$tmp/fx/wfruns"
"$SCRIPT" facts 77 >"$tmp/facts.json" 2>"$tmp/err"
check 'browser-test is rolling' true "$(jq -r .rolling "$tmp/facts.json")"
check 'its parent never ran' none "$(jq -r .parentConclusion "$tmp/facts.json")"
check 'rolling facts at attempt 1: no re-run, the bisect has it' 'skip rolling' "$("$SCRIPT" decide "$tmp/facts.json")"
# test.yml's push run is rolling too (DOR-5130), and bisected since DOR-5254.
jq '.run_attempt = 1 | .name = "test"' "$tmp/fx/run" >"$tmp/fx/run.new" && mv "$tmp/fx/run.new" "$tmp/fx/run"
"$SCRIPT" facts 77 >"$tmp/facts.json" 2>"$tmp/err"
check 'test is rolling' true "$(jq -r .rolling "$tmp/facts.json")"
check 'a test failure is never re-run here: the bisect has it' 'skip rolling' "$("$SCRIPT" decide "$tmp/facts.json")"

# --- the workflow: one waiting decision must not drop another workflow's ---
wf=$repo_root/.github/workflows/ci-auto-revert.yml
check 'a run has its own concurrency group' yes "$(grep -qF 'group: auto-revert-run-${{ github.event.workflow_run.id }}' "$wf" && echo yes || echo no)"
check 'decide settles' yes "$(grep -qF 'auto-revert.sh settle "$RUN_ID"' "$wf" && echo yes || echo no)"
check 'the job outlasts 90 reads' yes "$([ "$(awk '/^  decide:/{d=1} d && /timeout-minutes:/{print $2; exit}' "$wf")" -ge 100 ] && echo yes || echo no)"

# --- the rolling list cannot drift from the workflows that act on it ---
rolling_list=$(sed -n "s/^ROLLING_WORKFLOWS='\(.*\)'$/\1/p" "$SCRIPT" | jq -c 'sort')
bisect_list=$(awk '/^on:/{on=1} on && /^  workflow_run:/{wr=1} wr && /^    workflows:/{print; exit}' \
  "$repo_root/.github/workflows/ci-rolling-bisect.yml" |
  sed 's/^ *workflows: *//' | tr -d '[]' | tr ',' '\n' | sed 's/^ *//; s/ *$//' | sed '/^$/d' | jq -Rsc 'split("\n") | map(select(. != "")) | sort')
check 'ROLLING_WORKFLOWS is ci-rolling-bisect.yml'"'"'s workflows:' "$bisect_list" "$rolling_list"
check 'test (the unit suite) is in the rolling list (DOR-5254)' yes "$(jq -e 'index("test") != null' <<<"$rolling_list" >/dev/null && echo yes || echo no)"
check 'the rolling list is not empty' yes "$([ "$(jq length <<<"$rolling_list")" -gt 0 ] && echo yes || echo no)"
alert_expr=$(grep -E '^ *ROLLING:' "$repo_root/.github/workflows/ci-after-merge-alert.yml")
for w in $(jq -r '.[]' <<<"$rolling_list"); do
  check "ci-after-merge-alert.yml sets ROLLING=1 for $w" yes "$(grep -qF "== '$w'" <<<"$alert_expr" && echo yes || echo no)"
done
rm "$tmp/fx/main"
"$SCRIPT" facts 77 >/dev/null 2>&1
check 'an unreadable main is exit 2' 2 "$?"

# --- revert, in a real git repo with a bare origin and a stubbed gh ---
cat >"$tmp/gh2" <<'EOF2'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$GH_LOG"
case "$*" in
  # The first live run (Dec 1): the auto-revert label did not exist.
  "pr create"*"--label auto-revert"*) echo "could not add label: 'auto-revert' not found" >&2; exit 1 ;;
  "pr create"*) echo "https://example.invalid/pull/900" ;;
  "pr edit"*) [ -f "$GH_LABEL_OK" ] || { echo "label missing" >&2; exit 1; } ;;
  "label create"*) touch "$GH_LABEL_OK" ;;
  "pr merge"*) ;;
  *"/pulls/"*) echo dev1 ;;
  *"--method POST"*) ;;
  *) echo "stub gh: unexpected $*" >&2; exit 1 ;;
esac
EOF2
chmod +x "$tmp/gh2"
# Reads of the bare origin name it with --git-dir, never `git -C`: agent shells set
# safe.bareRepository=explicit, which refuses to discover a bare repo (DOR-3456).
gitrepo() {
  rm -rf "$tmp/origin.git" "$tmp/wc"
  git init -q --bare -b main "$tmp/origin.git"
  git init -q -b main "$tmp/wc"
  (
    cd "$tmp/wc" || exit 1
    git config user.name t && git config user.email t@t.invalid && git config commit.gpgsign false
    echo a >a && git add a && git commit -qm 'feat: base (#1)'
    echo b >b && git add b && git commit -qm 'feat: the culprit (#12)'
    echo c >c && git add c && git commit -qm 'chore(release): v1.0.0 (#13)'
    echo d >d && git add d && git commit -qm 'feat: later (#14)'
    git remote add origin "$tmp/origin.git" && git push -q origin main
  )
}
rv() { # sha [ANYWHERE]
  : >"$GH_LOG"
  rm -f "$tmp/label-ok"
  out=$(cd "$tmp/wc" && GH="$tmp/gh2" GH_LABEL_OK="$tmp/label-ok" ANYWHERE=${2:-} "$SCRIPT" revert "$1" 12 browser-test https://example.invalid/run/77 2>&1)
  rc=$?
}
sha_of() { git -C "$tmp/wc" log --format=%H --grep="$1" -1; }
gitrepo
CUL=$(sha_of culprit)
rv "$CUL"
check 'main moved past it, not ANYWHERE: no revert' 0 "$rc"
check 'and nothing opened' 0 "$(grep -c 'pr create' "$GH_LOG")"
rv "$CUL" 1
check 'ANYWHERE: a merge main moved past is reverted' 0 "$rc"
check 'the revert branch is pushed' yes "$(git --git-dir="$tmp/origin.git" rev-parse -q --verify "refs/heads/auto-revert/${CUL:0:12}" >/dev/null && echo yes || echo no)"
subj=$(git --git-dir="$tmp/origin.git" log -1 --format=%s "auto-revert/${CUL:0:12}")
check 'the branch holds a revert of it' yes "$(grep -q '^Revert "feat: the culprit' <<<"$subj" && echo yes || echo no)"
check 'a PR is opened with auto-merge' 1 "$(grep -c 'pr merge https://example.invalid/pull/900 --repo made-up/repo --auto' "$GH_LOG")"
# The label never decides whether the PR opens: it is added after, and created when missing.
check 'the PR opens without asking for the auto-revert label' 0 "$(grep -c 'pr create.*--label auto-revert' "$GH_LOG")"
check 'a missing label is created, then added' 'label create auto-revert|pr edit https://example.invalid/pull/900 --repo made-up/repo --add-label auto-revert' \
  "$(grep -E '^(label create auto-revert|pr edit .*auto-revert)' "$GH_LOG" | sed 's/ --repo made-up\/repo --color.*//' | tail -2 | paste -sd'|' -)"
check 'the bisect wording' yes "$(grep -q 'a bisect found #12' "$GH_LOG" && echo yes || echo no)"
check 'the author is told' 1 "$(grep -c 'issues/12/comments' "$GH_LOG")"
# A re-run of a failed probe gets a fresh bisect decision (the key holds the
# attempt), which names the same culprit again. The branch is named from the
# culprit, not the probe, so the second call opens and pushes nothing.
git -C "$tmp/wc" switch -q main
before=$(git --git-dir="$tmp/origin.git" rev-parse "refs/heads/auto-revert/${CUL:0:12}")
rv "$CUL" 1
check 'a revert branch already there: not twice' 0 "$(grep -c 'pr create' "$GH_LOG")"
check 'probe attempt 2, same culprit: nothing pushed' "$before" "$(git --git-dir="$tmp/origin.git" rev-parse "refs/heads/auto-revert/${CUL:0:12}")"
gitrepo
rv "$(sha_of 'release')" 1
check 'never the release commit' 0 "$(grep -c 'pr create' "$GH_LOG")"
check 'and says so' yes "$(grep -q 'release commit' <<<"$out" && echo yes || echo no)"
gitrepo
LATER=$(sha_of later)
rv "$LATER"
check 'at main head: the old path still reverts' 0 "$rc"
check 'and says the parent was tested again' yes "$(grep -q 'passed when tested again after the failure' "$GH_LOG" && echo yes || echo no)"
check 'with its own wording' yes "$(grep -q 'failed twice on main after #12' "$GH_LOG" && echo yes || echo no)"
gitrepo
rv cccccccccccccccccccccccccccccccccccccccc 1
check 'a sha not in the checkout: exit 1' 1 "$rc"
gitrepo
(cd "$tmp/wc" && echo b2 >b && git commit -qam 'feat: touches b (#15)' && git push -q origin main)
rv "$CUL" 1
check 'a revert that does not apply cleanly: exit 1' 1 "$rc"
check 'and nothing pushed' no "$(git --git-dir="$tmp/origin.git" rev-parse -q --verify "refs/heads/auto-revert/${CUL:0:12}" >/dev/null && echo yes || echo no)"
"$SCRIPT" revert abc 12 wf url >/dev/null 2>&1
check 'a bad sha is a usage error' 2 "$?"

"$SCRIPT" >/dev/null 2>&1
check 'no arguments is a usage error' 2 "$?"
"$SCRIPT" facts x >/dev/null 2>&1
check 'a bad run id is a usage error' 2 "$?"

echo "auto-revert fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
