#!/usr/bin/env bash
# shellcheck disable=SC2016 # the rows look for literal `$`, backticks and ${{ }}
# Fixture suite for the daily release's rehearsal (DOR-5574):
# `scripts/daily-release.sh rehearse` (scripts/release/daily-release-rehearse.sh)
# through a stubbed gh, npm, node and tag gate that log every call, and the
# rehearse job and the skip guards in .github/workflows/daily-release.yml.
# Needs bash, git, jq and python3.
#
#   bash scripts/test-daily-release-rehearse.sh
set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SCRIPT=$repo_root/scripts/daily-release.sh
LIB=$repo_root/scripts/release/daily-release-rehearse.sh
wf=$repo_root/.github/workflows/daily-release.yml
tmp=$(mktemp -d -t daily-release-rehearse.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
pass=0
fail=0
A=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
B=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
C=cccccccccccccccccccccccccccccccccccccccc
E=eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee

check() {
  if [ "$2" = "$3" ]; then pass=$((pass + 1)); else
    fail=$((fail + 1))
    printf 'FAIL  %s\n        expected: %s\n        actual:   %s\n' "$1" "$2" "$3" >&2
  fi
}
# contains <name> <needle> <haystack>: the needle as one block, every line in order.
contains() {
  if [[ "$3" == *"$2"* ]]; then pass=$((pass + 1)); else
    fail=$((fail + 1))
    printf 'FAIL  %s\n        missing: %s\n' "$1" "$2" >&2
  fi
}
count() { grep -cE -- "$1" <<<"$2"; }

# --- stubs: every call logged, with the token it carries ---
cat >"$tmp/gh" <<'EOF'
#!/usr/bin/env bash
tok=other
[ "${GH_TOKEN:-}" = wf-token ] && tok=wf
[ -z "${GH_TOKEN:-}" ] && tok=none
printf '[%s] %s\n' "$tok" "$*" >>"$LOG"
filter=''
args=("$@")
for ((i = 0; i < ${#args[@]}; i++)); do [ "${args[$i]}" = --jq ] && filter=${args[$((i + 1))]}; done
[ "$1" = api ] || exit 0
case "$*" in
  *--method*) exit 0 ;;
  *"/git/ref/heads/release/v"*) f=tip ;;
  *"/git/ref/tags/v"*) f=tagref ;;
  *"/git/tags/"*) f=tagobj ;;
  *"/git/commits/"*) f=rcommit; [ -f "$FX/rcommit_${2##*/}" ] && f=rcommit_${2##*/} ;;
  *"/compare/"*) f=compare; c=${2##*/compare/} && [ -f "$FX/compare_${c%%\?*}" ] && f=compare_${c%%\?*} ;;
  *"/contents/CHANGELOG.md"*) f=changelog ;;
  *"/releases/tags/"*) f=releasetag ;;
  *"/releases?"*) f=releases ;;
  *"desktop-release.yml/runs"*) f=desktopruns ;;
  *"publish-docker.yml/runs"*) f=dockerruns ;;
  *"update-homebrew.yml/runs"*) f=homebrewruns ;;
  *) exit 1 ;;
esac
[ -f "$FX/$f" ] || exit 1
[ -n "$filter" ] || { cat "$FX/$f"; exit 0; }
jq -rc "($filter
) | if . == null then \"\" else . end" "$FX/$f"
EOF
cat >"$tmp/npm" <<'EOF'
#!/usr/bin/env bash
printf 'npm %s (in %s, %s files)\n' "$*" "$PWD" "$(find . -mindepth 1 | wc -l | tr -d ' ')" >>"$LOG"
printf '%s\n' "$NPM_ANSWER"
EOF
cat >"$tmp/node" <<'EOF'
#!/usr/bin/env bash
printf '[%s] node %s (GITHUB_REPOSITORY=%s GITHUB_TOKEN=%s)\n' "${GH_TOKEN:-none}" "$*" "${GITHUB_REPOSITORY:-}" \
  "${GITHUB_TOKEN:+set}" >>"$LOG"
case "${NODE_ANSWER:-plan}" in
  plan) printf 'stamped 0.142.0: release-notes.ts\nM VERSION\nM CHANGELOG.md\n' >&2; echo "PLAN $TREE" ;;
  refuse) printf '::warning::forged\n  ::error::indented\nsee ##[add-mask]x\nx/y.ts is not a file the release commit changed\n' >&2
    exit 1 ;;
  junk) echo hello ;;
esac
EOF
cat >"$tmp/gate" <<'EOF'
#!/usr/bin/env bash
printf 'gate %s\n' "$*" >>"$LOG"
echo "gate says ${GATE_RC:-0}"
exit "${GATE_RC:-0}"
EOF
chmod +x "$tmp/gh" "$tmp/npm" "$tmp/node" "$tmp/gate"
export GH="$tmp/gh" NPM="$tmp/npm" NODE="$tmp/node" TAG_GATE="$tmp/gate" LOG="$tmp/log" REPO=made-up/repo \
  FX=$tmp/fx REPO_URL=$tmp/no-remote NOW=2026-11-24T18:00:00Z TREE=$E
mkdir -p "$tmp/fx" "$tmp/main"

# The newest on npm is 0.142.0; R = $B is the tag and the branch tip, its one
# parent $A the merge base with main's tip $C. Published with its .dmg.
fx() {
  rm -f "$tmp/fx"/*
  echo "{\"object\":{\"sha\":\"$B\"}}" >"$tmp/fx/tip"
  echo "{\"object\":{\"type\":\"commit\",\"sha\":\"$B\"}}" >"$tmp/fx/tagref"
  echo "{\"parents\":[{\"sha\":\"$A\"}],\"message\":\"chore(release): v0.142.0\"}" >"$tmp/fx/rcommit"
  echo "{\"ahead_by\":1,\"merge_base_commit\":{\"sha\":\"$A\"}}" >"$tmp/fx/compare"
  echo '[]' >"$tmp/fx/releases"
  echo '{"draft":false,"published_at":"2026-11-24T16:00:00Z","assets":[{"name":"DorkOS-0.142.0-arm64.dmg"}]}' >"$tmp/fx/releasetag"
  for f in desktopruns dockerruns homebrewruns; do echo '{"workflow_runs":[]}' >"$tmp/fx/$f"; done
  printf '%s\n' '# Changelog' '' '## [0.142.0] - 2026-11-24' '' '### Added' '' '- Rooms remember your layout' \
    '- ::warning::a fragment line' '' '## [0.141.0] - 2026-11-23' '' '- Older' >"$tmp/fx/changelog"
}
run() {
  : >"$LOG"
  : >"$tmp/summary"
  GITHUB_STEP_SUMMARY=$tmp/summary GH_TOKEN=wf-token GITHUB_TOKEN=wf-token NPM_ANSWER=${NPM_ANSWER-0.142.0} \
    "$SCRIPT" rehearse "$tmp/main" "$C" >"$tmp/out" 2>&1
  rc=$?
  sum=$(cat "$tmp/summary")
}
writes() { count '--method|\] (workflow|pr|issue|release) |/issues|/dispatches' "$(cat "$LOG")"; }
row() { grep -F "| $1 v0.142.0 |" <<<"$sum"; }
READS="[wf] api repos/made-up/repo/git/ref/heads/release/v0.142.0
[wf] api repos/made-up/repo/git/ref/tags/v0.142.0"

# --- a full rehearsal: every step OK, nothing written ---
fx
run
check 'full: exit 0' 0 "$rc"
check 'full: no write, dispatch or issue call' 0 "$(writes)"
check 'full: the gh calls, in order, all with the read-only token' "$READS
[wf] api repos/made-up/repo/actions/workflows/desktop-release.yml/runs?event=workflow_dispatch&branch=main&per_page=50
[wf] api repos/made-up/repo/actions/workflows/publish-docker.yml/runs?event=workflow_dispatch&branch=main&per_page=50
[wf] api repos/made-up/repo/releases?per_page=100
[wf] api -H Accept: application/vnd.github.raw+json repos/made-up/repo/contents/CHANGELOG.md?ref=$B
[wf] api repos/made-up/repo/releases/tags/v0.142.0
[wf] api repos/made-up/repo/actions/workflows/update-homebrew.yml/runs?event=workflow_dispatch&branch=main&created=%3E%3D2026-11-24T16:00:00Z&per_page=1
$READS
[wf] api repos/made-up/repo/git/commits/$B
[wf] api repos/made-up/repo/compare/$C...$B" "$(grep '^\[' "$LOG" | grep -v '\] node ' | sed 's/ --jq .*$//')"
check 'full: npm is read once, from an empty folder' "1 0" \
  "$(count '^npm view dorkos version ' "$(cat "$LOG")") $(sed -n 's/^npm .*, \([0-9]*\) files)$/\1/p' "$LOG")"
check 'full: backmerge.ts with --dry-run, and no token in its env' \
  "[none] node $repo_root/scripts/release/backmerge.ts --dry-run --version 0.142.0 --repo $tmp/main --base $C --release $B (GITHUB_REPOSITORY=made-up/repo GITHUB_TOKEN=)" \
  "$(grep '\] node ' "$LOG")"
check "full: main's tag gate on the tag's commit, in a clone of its own" 'yes 1' \
  "$(grep -qE "^gate --dir /.*/tag-check --sha $B --ref refs/tags/v0.142.0 --what .* --summary " "$LOG" && echo yes) $(count '^gate ' "$(cat "$LOG")")"
contains 'full: the summary says CUT is the NEXT version and the rest replay X.Y.Z' \
  'CUT, in the plan job'"'"'s summary above, is a dry run of the NEXT version, from main as it is now. SURFACES, HOMEBREW and BACKMERGE below replay v0.142.0, the newest version on npm. They are not one release.' "$sum"
check 'full: one OK line per step' '| SURFACES v0.142.0 | OK |
| HOMEBREW v0.142.0 | OK |
| BACKMERGE v0.142.0 | OK |' "$(grep -E '^\| (SURFACES|HOMEBREW|BACKMERGE) ' <<<"$sum")"
contains 'full: the draft request it would send' 'Would create the draft release: `{"tag_name":"v0.142.0","name":"v0.142.0","draft":true}`' "$sum"
contains 'full: the desktop dispatch it would make' 'Would dispatch: `gh workflow run desktop-release.yml --repo made-up/repo --ref main -f tag=v0.142.0`.' "$sum"
contains 'full: the Docker dispatch it would make' 'Would dispatch: `gh workflow run publish-docker.yml --repo made-up/repo --ref main -f tag=v0.142.0`.' "$sum"
contains 'full: the Homebrew dispatch it would make' 'Would dispatch: `gh workflow run update-homebrew.yml --repo made-up/repo --ref main -f tag=v0.142.0`.' "$sum"
contains 'full: the back-merge plan' "tree \`$E\`" "$sum"
contains 'full: the notes, fenced, in the summary' $'```text\n### Added\n\n- Rooms remember your layout\n- ::warning::a fragment line' "$sum"
contains 'full: the changed paths, fenced, in the summary' $'```text\nstamped 0.142.0: release-notes.ts\nM VERSION\nM CHANGELOG.md\n```' "$sum"
check 'full: untrusted lines reach the log only behind the prefix' '  | - ::warning::a fragment line' "$(grep -F 'a fragment line' "$tmp/out")"
check 'full: no log line can start a workflow command' 0 "$(count '^[[:space:]]*::|##\[' "$(cat "$tmp/out")")"

# --- the first rehearsal today: no release/vX.Y.Z branch ---
fx
rm "$tmp/fx/tip"
run
check 'no branch: exit 1' 1 "$rc"
check 'no branch: no write, dispatch or issue call' 0 "$(writes)"
check 'no branch: SURFACES refuses as the live step would' '| SURFACES v0.142.0 | REFUSED: release/v0.142.0 could not be read |' "$(row SURFACES)"
check 'no branch: BACKMERGE refuses as the live step would' '| BACKMERGE v0.142.0 | REFUSED: release/v0.142.0 could not be read |' "$(row BACKMERGE)"
check 'no branch: HOMEBREW still replays' '| HOMEBREW v0.142.0 | OK |' "$(row HOMEBREW)"
check 'no branch: the notes and the tag gate still run on the tag; backmerge.ts never does' '1 1 0' \
  "$(count 'CHANGELOG.md' "$(cat "$LOG")") $(count '^gate ' "$(cat "$LOG")") $(count '\] node ' "$(cat "$LOG")")"
check 'no branch: each refusal printed once in the log' 2 "$(count '^REFUSED ' "$(cat "$tmp/out")")"

# --- each refusal, with nothing written ---
fx
echo "{\"object\":{\"type\":\"commit\",\"sha\":\"$C\"}}" >"$tmp/fx/tagref"
run
check 'tag not the tip: both refuse with the live reason' "1 0 2" \
  "$rc $(writes) $(count "tag v0.142.0 is at ${C:0:12}, not at the tip of release/v0.142.0 \(${B:0:12}\) \|" "$sum")"
fx
GATE_RC=1 run
check 'the tag gate refuses: SURFACES refuses, nothing written' '1 0' "$rc $(writes)"
check 'the tag gate refuses: its reason' '| SURFACES v0.142.0 | REFUSED: tag-is-on-main.sh refuses v0.142.0 (output below) |' "$(row SURFACES)"
check 'the tag gate refuses: its output behind the prefix' '  | gate says 1' "$(grep -F 'gate says' "$tmp/out")"
fx
NODE_ANSWER=refuse run
check 'backmerge.ts refuses: BACKMERGE refuses, nothing written' '1 0' "$rc $(writes)"
check 'backmerge.ts refuses: the live reason' "| BACKMERGE v0.142.0 | REFUSED: the back-merge of ${B:0:12} onto main at ${C:0:12} was refused or failed |" "$(row BACKMERGE)"
check 'backmerge.ts refuses: no log line can start a workflow command' 0 "$(count '^[[:space:]]*::|##\[' "$(cat "$tmp/out")")"
contains 'backmerge.ts refuses: its output in the log, prefixed' $'  | ::warning::forged\n  |   ::error::indented\n  | see #-#[add-mask]x' "$(cat "$tmp/out")"
contains 'backmerge.ts refuses: its output verbatim in the summary' $'::warning::forged\n  ::error::indented\nsee ##[add-mask]x' "$sum"
fx
NODE_ANSWER=junk run
check 'backmerge.ts prints no plan: refuse' '| BACKMERGE v0.142.0 | REFUSED: backmerge.ts --dry-run printed no plan |' "$(row BACKMERGE)"
fx
echo "{\"ahead_by\":2,\"merge_base_commit\":{\"sha\":\"$A\"}}" >"$tmp/fx/compare"
run
check 'R two commits ahead of main: refuse before backmerge.ts' "1 0" "$rc $(count '\] node ' "$(cat "$LOG")")"
# A pick of main above the release commit $B, the tag and tip at it (v0.159.0):
# the replay steps down to $B as the live step does.
D=dddddddddddddddddddddddddddddddddddddddd
S1=1111111111111111111111111111111111111111
fx
echo "{\"object\":{\"sha\":\"$D\"}}" >"$tmp/fx/tip"
echo "{\"object\":{\"type\":\"commit\",\"sha\":\"$D\"}}" >"$tmp/fx/tagref"
jq -cn --arg b "$B" --arg s "$S1" '{parents: [{sha: $b}], message: "fix: a thing (#5994)\n\n(cherry picked from commit \($s))"}' >"$tmp/fx/rcommit_$D"
echo '{"status":"ahead"}' >"$tmp/fx/compare_$S1...$C"
run
check 'a pick above the release commit: backmerge.ts plans the release commit' "yes" \
  "$(grep -qF -- "--base $C --release $B " "$LOG" && echo yes || echo no)"
fx
echo "{\"object\":{\"sha\":\"$D\"}}" >"$tmp/fx/tip"
echo "{\"object\":{\"type\":\"commit\",\"sha\":\"$D\"}}" >"$tmp/fx/tagref"
jq -cn --arg b "$B" --arg s "$S1" '{parents: [{sha: $b}], message: "fix: a thing (#5994)\n\n(cherry picked from commit \($s))"}' >"$tmp/fx/rcommit_$D"
echo '{"status":"diverged"}' >"$tmp/fx/compare_$S1...$C"
run
check 'a pick above whose source is not on main: refuse before backmerge.ts' \
  "1 0 | BACKMERGE v0.142.0 | REFUSED: ${D:0:12} above the release commit is a cherry-pick of ${S1:0:12}, which is not on main at ${C:0:12} |" \
  "$rc $(count '\] node ' "$(cat "$LOG")") $(row BACKMERGE)"
fx
printf '%s\n' '## [0.142.0]' '' '- Thanks @stranger' '' '## [0.141.0]' >"$tmp/fx/changelog"
run
check 'a bare @mention: SURFACES refuses' '| SURFACES v0.142.0 | REFUSED: the notes for v0.142.0 hold a bare @mention (release_mentions.py), or could not be checked |' "$(row SURFACES)"
fx
printf '%s\n' '## [0.142.0]' '' '- Use ```` fences ````' '' '## [0.141.0]' >"$tmp/fx/changelog"
run
contains 'notes with a backtick run: a longer fence' $'`````text\n- Use ```` fences ````' "$sum"
fx
echo '[{"id":5,"tag_name":"v0.142.0","draft":false}]' >"$tmp/fx/releases"
run
check 'a published release no desktop run made: refuse' '| SURFACES v0.142.0 | REFUSED: release v0.142.0 is published, but desktop-release.yml has no run for the tag, so this flow did not publish it |' "$(row SURFACES)"
fx
echo '{"workflow_runs":[{"display_title":"Desktop Release v0.142.0","status":"completed","conclusion":"success","created_at":"2026-11-24T16:00:00Z","id":4}]}' >"$tmp/fx/desktopruns"
echo '{"workflow_runs":[{"id":9}]}' >"$tmp/fx/homebrewruns"
echo '{"workflow_runs":[{"display_title":"Publish Docker Image v0.142.0","status":"completed","conclusion":"success","created_at":"2026-11-24T16:00:00Z","id":5}]}' >"$tmp/fx/dockerruns"
run
check 'surfaces and Homebrew done: OK, no dispatch, no release list read' '0 0 0' \
  "$rc $(count '^Would dispatch' "$sum") $(count '/releases\?' "$(cat "$LOG")")"
fx
echo '{"draft":false,"published_at":"2026-11-24T16:00:00Z","assets":[{"name":"latest-mac.yml"}]}' >"$tmp/fx/releasetag"
run
check 'no .dmg yet: HOMEBREW refuses as the live step would' '| HOMEBREW v0.142.0 | REFUSED: release v0.142.0 is not published with a .dmg yet |' "$(row HOMEBREW)"

# --- refused before any call ---
fx
APP_TOKEN=app-token run
check 'APP_TOKEN set: exit 2, no npm or gh call' '2 ' "$rc $(cat "$LOG")"
for bad in '0.142.0-beta.1' 'v0.142.0' '$(touch x)' ''; do
  NPM_ANSWER=$bad run
  check "npm answers '$bad': exit 2 before any gh call, not echoed" '2 0 no' \
    "$rc $(count '^\[' "$(cat "$LOG")") $([ -n "$bad" ] && grep -qF -- "$bad" "$tmp/out" && echo yes || echo no)"
done
"$SCRIPT" rehearse "$tmp/main" abc >/dev/null 2>&1
check 'rehearse: B must be a full sha' 2 "$?"
"$SCRIPT" rehearse "$tmp/no-such-dir" "$C" >/dev/null 2>&1
check 'rehearse: the checkout must exist' 2 "$?"

# --- the rehearsal script reaches no write ---
code=$(grep -vE '^[[:space:]]*#' "$LIB")
check 'the script names its read-only helpers' 1 "$(count '^rehearse\(\) \{$' "$code")"
check 'the script calls no write, dispatch, issue or live step' 0 \
  "$(count '"\$GH" (workflow|pr|issue|release)|--method|needs_hand|APP_TOKEN=|(^|[[:space:];&|])(surfaces|backmerge|rebackmerge|homebrew) "|--commit' "$code")"
contains 'the back-merge runs with --dry-run and no token (pinned)' \
  'if env -u GH_TOKEN -u GITHUB_TOKEN GITHUB_REPOSITORY="$REPO" "$NODE" "$TOOLS/scripts/release/backmerge.ts" --dry-run \' "$code"
check 'backmerge.ts is called once, in that line' 1 "$(count 'backmerge\.ts' "$(grep -v '"backmerge.ts' <<<"$code")")"

# --- the workflow ---
# job <id> [workflow]: that job's lines. Ids of letters, digits, _ and -.
job() { awk -v j="  $1:" '$0 == j {on = 1; print; next} on && /^  [A-Za-z0-9_-]+:$/ {exit} on' "${2:-$wf}"; }
# key <job text> <key>: that job-level key and the lines indented under it.
key() { awk -v k="    $2:" 'index($0, k) == 1 {on = 1; print; next} on && /^    [^ ]/ {exit} on' <<<"$1"; }
rh=$(job rehearse)
check 'rehearse: the job is there' yes "$([ "$(wc -l <<<"$rh")" -gt 20 ] && echo yes || echo no)"
contains 'rehearse: it runs the rehearsal' '        run: bash tools/scripts/daily-release.sh rehearse main "$B"' "$rh"
check 'rehearse: after the plan' '    needs: plan' "$(key "$rh" needs)"
check 'rehearse: a rehearsal on main only, after a plan that succeeded' "    if: >-
      !cancelled() && needs.plan.result == 'success' && inputs.rehearse &&
      github.ref == 'refs/heads/main'" "$(key "$rh" if)"
check 'rehearse: permissions are exactly contents and actions, read' $'    permissions:\n      contents: read\n      actions: read' "$(key "$rh" permissions)"
check 'rehearse: every permissions entry is read' 0 "$(count ':' "$(key "$rh" permissions | sed 1d | grep -v ': read$')")"
for s in 'secrets\.' 'id-token' 'environment:' 'outputs:' '--commit' 'git-data-commit' 'create-github-app-token' \
  'always\(\)' '--method' 'workflow run' 'pr (create|merge)' 'secrets: inherit' 'uses: \./' '\.ya?ml@'; do
  check "rehearse: names no $s" 0 "$(count "$s" "$rh")"
done
check 'rehearse: names no secret in any form' 0 "$(count '(^|[^A-Za-z0-9_-])[Ss][Ee][Cc][Rr][Ee][Tt][Ss]([^A-Za-z0-9_-]|$)' "$rh")"
check 'rehearse: its own concurrency group, never cancelled' $'    concurrency:\n      group: daily-release-rehearse\n      cancel-in-progress: false' "$(key "$rh" concurrency)"
check 'rehearse: two checkouts, both without persisted credentials' '2 2' \
  "$(count 'uses: actions/checkout@' "$rh") $(count '^          persist-credentials: false$' "$rh")"
check 'rehearse: every action pinned to a SHA' '3 0' \
  "$(count ' uses: ' "$rh") $(count ' uses: ' "$(grep ' uses: ' <<<"$rh" | grep -vE '@[0-9a-f]{40} # v')")"
check "rehearse: main's tools at github.sha" '          ref: ${{ github.sha }}' "$(grep -m1 '          ref: ' <<<"$rh")"
check 'rehearse: the workflow token only' '2 2' "$(count 'GH_TOKEN' "$rh") $(count '^          GH_TOKEN: \$\{\{ github.token \}\}$' "$rh")"

# The skip: hold, cut and advance each need !inputs.rehearse, in its boolean
# form and never compared with a string, and the plan sets live=false.
check 'hold skips on a rehearsal' "    if: >-
      !cancelled() && needs.plan.result == 'success' && needs.plan.outputs.live == 'true' &&
      !inputs.rehearse && needs.plan.outputs.step == 'rollback'" "$(key "$(job hold)" if)"
check 'cut skips on a rehearsal' "    if: >-
      !cancelled() && needs.plan.result == 'success' && needs.plan.outputs.live == 'true' &&
      !inputs.rehearse && (needs.plan.outputs.step == 'cut' ||
      (needs.plan.outputs.step == 'rollback' && needs.hold.result == 'success'))" "$(key "$(job cut)" if)"
check 'advance skips on a rehearsal' "    if: >-
      !cancelled() && needs.plan.result == 'success' && needs.plan.outputs.live == 'true' &&
      !inputs.rehearse &&
      contains(fromJSON('[\"qa\",\"tag\",\"publish\",\"surfaces\",\"homebrew\",\"backmerge\",\"rebackmerge\"]'), needs.plan.outputs.step)" "$(key "$(job advance)" if)"
check 'qa-ask skips on a rehearsal: it would open an issue' "    if: >-
      !cancelled() && needs.plan.result == 'success' && needs.plan.outputs.live == 'true' &&
      !inputs.rehearse && needs.plan.outputs.qa_go != ''" "$(key "$(job qa-ask)" if)"
check 'inputs.rehearse is never compared with a string' 0 "$(count "inputs\.rehearse *[!=]=|[!=]= *inputs\.rehearse|event\.inputs\.rehearse" "$(cat "$wf")")"
# hold and advance carry !cancelled() and plan's success, as cut does: with no
# status function GitHub adds success(), false when any ancestor was skipped,
# and `due` is skipped on every dispatch (a dispatched rollback or advance).
check 'hold, cut and advance run past a skipped due' 3 \
  "$(for j in hold cut advance; do key "$(job $j)" if | tr -d '\n' | grep -c "!cancelled() && needs.plan.result == 'success'"; done | paste -sd+ - | bc)"
# slot-done never runs on a rehearsal (t1g), whatever due says.
check 'slot-done skips on a rehearsal' "    if: >-
      !cancelled() && !inputs.rehearse && needs.plan.result == 'success' && needs.plan.outputs.step == 'cut' &&
      ((needs.due.outputs.due == 'true' && needs.cut.result != 'failure') ||
      (github.event_name == 'workflow_dispatch' && needs.cut.result == 'success'))" "$(key "$(job slot-done)" if)"
# postpub-due dispatches nothing itself, but a rehearsal wakes no check (ledger 261223-222053).
check 'postpub-due skips on a rehearsal' "    if: >-
      !cancelled() && needs.plan.result == 'success' && needs.plan.outputs.live == 'true' &&
      !inputs.rehearse" "$(key "$(job postpub-due)" if)"
check 'inputs.rehearse: the six skips, the rehearse job, the run group and two env lines' 10 "$(count 'inputs\.rehearse' "$(grep -v '^ *#' "$wf")")"
check 'a rehearsal run has its own run group' $'concurrency:\n  group: daily-release${{ inputs.rehearse && \'-rehearsal\' || \'\' }}\n  cancel-in-progress: false' \
  "$(awk '/^concurrency:$/ {on = 1} on && /^$/ {exit} on' "$wf")"

# Condition 2: every job that names a secret names `automation`. A secret is
# any line with the word secrets: secrets.X, secrets['X'], toJSON(secrets),
# `secrets: inherit` or a job-level secrets: map, in any letter case
# (GitHub contexts ignore case, so Secrets.X is a secret too).
SECRET='(^|[^A-Za-z0-9_-])[Ss][Ee][Cc][Rr][Ee][Tt][Ss]([^A-Za-z0-9_-]|$)'
pre=$(awk '/^jobs:$/ {exit} {print}' "$wf")
check 'no secret before the jobs (workflow env, defaults)' '1 0' "$(count '^env:$' "$pre") $(count "$SECRET" "$pre")"
jobs_of() { awk '/^jobs:$/ {on = 1; next} on && /^  [A-Za-z0-9_-]+:$/ {sub(/:$/, ""); sub(/^  /, ""); print}' "$1"; }
census() { # <workflow>: one row per job that names a secret; prints those jobs
  local j
  for j in $(jobs_of "$1"); do
    [ "$(count "$SECRET" "$(job "$j" "$1")")" -gt 0 ] || continue
    printf '%s ' "$j"
    check "$j: names environment: automation" '    environment: automation' "$(key "$(job "$j" "$1")" environment)"
  done
}
printf '%s\n' 'jobs:' '  a-ok:' '    environment: automation' '    steps:' '      - run: echo "$T"' '        env:' \
  '          T: ${{ secrets.T }}' '  x_1:' '    steps:' '      - run: echo "$T"' '        env:' '          T: ${{ secrets.T }}' \
  '  y_2:' '    uses: ./.github/workflows/w.yml' '    secrets: inherit' '  z3:' '    uses: ./.github/workflows/w.yml' \
  '    secrets:' '      T: ${{ vars.T }}' '  w_4:' '    steps:' '      - run: echo "$T"' '        env:' \
  "          T: \${{ secrets['T'] }}" '  v5:' '    steps:' '      - run: echo "$S"' '        env:' \
  '          S: ${{ toJSON(secrets) }}' '  u6:' '    steps:' '      - run: echo "$U"' '        env:' \
  '          U: ${{ Secrets.U }}' >"$tmp/census.yml"
check "the census fails x_1, y_2, z3, w_4, v5 and u6: secrets., inherit, a map, secrets['T'], toJSON(secrets), Secrets.U" \
  'a-ok x_1 y_2 z3 w_4 v5 u6 |6' \
  "$(fail=0; census "$tmp/census.yml" 2>/dev/null; echo "|$fail")"
census "$wf" >"$tmp/with" # in this shell, so its rows count
check 'the jobs that name a secret: cut and advance only' 'cut advance ' "$(cat "$tmp/with")"
check 'every secret line is in those jobs' "$(count "$SECRET" "$(cat "$wf")")" \
  "$(($(count "$SECRET" "$(job cut)") + $(count "$SECRET" "$(job advance)")))"

# No ${{ }} inside any run: a block (`run: |`) or a one-line `run:`.
exprs() { awk '/^ *(- )?run: [|>]/ {match($0, /^ */); ind = RLENGTH; on = 1; next}
  on { match($0, /^ */); if ($0 != "" && RLENGTH <= ind) on = 0 }
  on && /\$\{\{/ {n++} !on && /^ *(- )?run: / && /\$\{\{/ {n++} END {print n + 0}'; }
check 'the ban sees a one-line run' 1 "$(printf '      - run: echo ${{ inputs.x }}\n' | exprs)"
check 'the ban sees a run block' 1 "$(printf '        run: |\n          echo ${{ inputs.x }}\n' | exprs)"
check 'the ban sees a - run: | and a - run: > block' 2 \
  "$(printf '      - run: |\n          echo ${{ inputs.x }}\n      - run: >\n          echo ${{ inputs.y }}\n' | exprs)"
check 'no expression inside any run in the workflow' 0 "$(exprs <"$wf")"

# The plan job's shell, run as it is written: steps by name, de-indented.
step_run() { awk -v n="      - name: $1" '$0 == n {s = 1; next} s && /^      - / {exit}
  s && /^        run: \|/ {on = 1; next} on && $0 != "" && !/^          / {exit} on {sub(/^          /, ""); print}' "$wf"; }
mkdir -p "$tmp/planjob/tools/scripts/release" "$tmp/bin"
printf '#!/usr/bin/env bash\ncase "$1" in inputs* | step-outputs) exec bash %s "$@" ;; esac\necho "$1" >>"%s/called"\n[ "$1" = decide ] && echo "NONE nothing"\nexit 0\n' "$SCRIPT" "$tmp" \
  >"$tmp/planjob/tools/scripts/daily-release.sh"
printf '#!/usr/bin/env bash\necho "usage: release-commit.ts" >&2\nexit 2\n' >"$tmp/bin/node"
chmod +x "$tmp/bin/node"
step_run 'Read the state and decide the next step' >"$tmp/decide.sh"
step_run 'Write the step summary' >"$tmp/summary.sh"
check 'the plan steps were found' yes "$([ -s "$tmp/decide.sh" ] && [ -s "$tmp/summary.sh" ] && echo yes || echo no)"
decide() { # <REHEARSE> <ACTION> <BAD_VERSION>
  rm -f "$tmp/called"
  (cd "$tmp/planjob" && REHEARSE=$1 ACTION=$2 BAD_VERSION=$3 RUNNER_TEMP=$tmp GITHUB_OUTPUT=$tmp/o bash "$tmp/decide.sh" >"$tmp/d.out" 2>&1)
  echo "$? $(cat "$tmp/called" 2>/dev/null | head -1)"
}
check 'decide: a rehearsal with action=cut reads the facts' '0 facts' "$(decide true cut '')"
check 'decide: a rehearsal with action=advance refuses before facts' '1 ' "$(decide true advance '')"
check 'decide: a rehearsal with action=rollback refuses before facts' '1 ' "$(decide true rollback 0.142.0)"
check 'decide: a rehearsal with a bad_version refuses before facts' '1 ' "$(decide true cut 0.142.0)"
check 'decide: the refusal names the action and never echoes bad_version' 'yes no' \
  "$(grep -qF 'a rehearsal uses action=cut' "$tmp/d.out" && echo yes) $(grep -qF 0.142.0 "$tmp/d.out" && echo yes || echo no)"
check 'decide: no rehearsal (a cron run): unchanged' '0 facts' "$(decide '' advance '')"
live() { # <REHEARSE> <LIVE_VAR>: the live output of the summary step
  local rehearse=$1 live_var=$2
  : >"$tmp/o"
  (cd "$tmp/planjob" && NODE=$tmp/bin/node REHEARSE=$rehearse LIVE_VAR=$live_var DECISION='NONE nothing' PICK='' P='' PLAN_EXIT='' \
    VERSION='' PREVIOUS=0.141.0 ROLLBACK='' RUNNER_TEMP=$tmp GITHUB_OUTPUT=$tmp/o GITHUB_STEP_SUMMARY=$tmp/s \
    bash "$tmp/summary.sh" >/dev/null 2>&1)
  echo "$? $(sed -n 's/^live=//p' "$tmp/o")"
}
check 'plan: DAILY_RELEASE_LIVE=on goes live' '0 true' "$(live false on)"
check 'plan: a cron run (no inputs) with LIVE on goes live' '0 true' "$(live '' on)"
check 'plan: a rehearsal with DAILY_RELEASE_LIVE=on stays dry (cut, hold and advance skip)' '0 false' "$(live true on)"
check 'plan: the live=false line, pinned' '  [ "${REHEARSE:-}" != true ] || live=false' "$(grep -F '|| live=false' "$repo_root/scripts/release/daily-release-summary.sh")"

echo "daily-release rehearsal fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
