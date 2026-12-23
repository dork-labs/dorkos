#!/usr/bin/env bash
# shellcheck disable=SC2016 # the summary checks look for literal backticks
# Fixture suite for scripts/daily-release.sh (DOR-5123). `decide` and `summary`
# are pure; `facts` and `pick` run against a stubbed `gh`, `npm` and release
# gate that answer from fixture files and log every call; `commits` runs on a
# throwaway git repo. Needs bash, git and jq.
#
#   bash scripts/test-daily-release.sh
set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SCRIPT=$repo_root/scripts/daily-release.sh
tmp=$(mktemp -d -t daily-release-test.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
pass=0
fail=0
A=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
B=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
C=cccccccccccccccccccccccccccccccccccccccc
D=dddddddddddddddddddddddddddddddddddddddd

out=""
check() {
  if [ "$2" = "$3" ]; then
    pass=$((pass + 1))
  else
    fail=$((fail + 1))
    printf 'FAIL  %s\n        expected: %s\n        actual:   %s\n' "$1" "$2" "$3" >&2
  fi
}
# contains <name> <needle> <haystack>: the needle as one block, every line in
# order (grep -F would pass a multi-line needle when any one line matched).
contains() {
  if [[ "$3" == *"$2"* ]]; then pass=$((pass + 1)); else
    fail=$((fail + 1))
    printf 'FAIL  %s\n        missing: %s\n' "$1" "$2" >&2
  fi
}

# --- decide: base facts (nothing in flight), then jq edits ---
d() {
  jq -n '{now: "2026-11-24T15:00:00Z", action: "cut", hold: "", mainVersion: "0.141.0",
    previous: "0.141.0", unreadable: [], inflight: null}' | jq "${1:-.}" >"$tmp/f.json"
  out=$("$SCRIPT" decide "$tmp/f.json" 2>&1)
}
# i <in-flight edit> [<top-level edit>]: one release in flight, its PR merged
# and everything after it done up to an open back-merge.
i() {
  d ".inflight = {version: \"0.142.0\", branchSha: \"$B\", base: \"$A\", pr: \"merged\", prNumber: 9,
    tag: true, artifact: \"success\", onNpm: true, release: \"published\", dmg: true, desktop: \"success\",
    docker: \"success\", homebrew: \"ran\", backmerge: \"open\", publishInFlight: false}
    | .inflight |= ($1) | ${2:-.}"
}

d
check 'nothing in flight, no hold: cut' CUT "$out"
d '.hold = "fixing the login bug"'
check 'a hold stops the cut' 'WAIT DAILY_RELEASE_HOLD is set: fixing the login bug' "$out"
d '.mainVersion = "0.142.0"'
check 'main VERSION ahead of npm, nothing in flight: a hand release is running' \
  'WAIT main VERSION 0.142.0 is not v0.141.0, the latest dorkos on npm, and no release branch is in flight (a release by hand is in progress)' "$out"
d '.holdIssue = {number: 77, title: "Release hold: v0.142.0 was rolled back"}'
check 'an open release-hold issue stops the cut' 'WAIT the release-hold issue #77 is open: Release hold: v0.142.0 was rolled back' "$out"
d '.holdIssue = null'
check 'hold cleared (no open release-hold issue): the cut proceeds' CUT "$out"
d '.action = "merge"'
check 'an unknown action is refused' 'REFUSE unknown action merge' "$out"
d '.action = "advance"'
check 'advance with nothing in flight does nothing' 'NONE no release in flight' "$out"
d '.unreadable = ["latest release", "npm"]'
check 'a failed read refuses' 'REFUSE unreadable: latest release, npm' "$out"
d 'del(.unreadable)'
check 'no unreadable list refuses' 'REFUSE unreadable: facts' "$out"
d '.action = "rollback" | .unreadable = ["x"]'
check 'unreadable comes before anything else' 'REFUSE unreadable: x' "$out"

# --- decide: rollback (design §6). 0.142.0 is the newest on npm; 0.141.0, the
# release before it, is one release commit on top of P_prev = $A. ---
r() {
  d ".action = \"rollback\" | .mainVersion = \"0.142.0\" | .previous = \"0.142.0\"
    | .rollback = {bad: \"0.142.0\", newest: \"0.142.0\", prev: \"0.141.0\", pPrev: \"$A\", aheadBy: 1} | ${1:-.}"
}
r
check 'rollback of the newest version: cut at P_prev' "ROLLBACK 0.142.0 0.141.0 $A" "$out"
r '.hold = "x" | .holdIssue = {number: 1, title: "t"}'
check 'a hold never stops the rollback itself' "ROLLBACK 0.142.0 0.141.0 $A" "$out"
r '.rollback.bad = "0.141.0"'
check 'bad_version not the newest: refuse' \
  'REFUSE 0.141.0 is not the newest published version (npm has 0.142.0); only the newest can be rolled back' "$out"
r '.rollback.bad = "" | .rollback.newest = "0.142.0"'
check 'no bad_version: refuse' 'REFUSE a rollback needs bad_version as X.Y.Z' "$out"
r '.rollback.bad = "v0.142.0"'
check 'bad_version must be plain X.Y.Z' 'REFUSE a rollback needs bad_version as X.Y.Z' "$out"
r '.rollback.prev = ""'
check 'nothing published before it: refuse' 'REFUSE npm has no version before 0.142.0 to roll back to' "$out"
r '.rollback.pPrev = ""'
check 'unknown P_prev: refuse' \
  'REFUSE the commit v0.141.0 was cut at is unknown (no tag v0.141.0, or GitHub could not compare it with main)' "$out"
r '.rollback.aheadBy = 3'
check 'v<prev> is not one release commit on main (a hand hotfix): refuse' \
  'REFUSE v0.141.0 is 3 commits ahead of main, not one release commit on top of it, so main cannot rebuild it; roll back by hand' "$out"
r ".inflight = {version: \"0.142.0\", branchSha: \"$B\", base: \"$C\", pr: \"merged\", prNumber: 9, tag: true,
  artifact: \"success\", onNpm: true, release: \"none\", dmg: false, desktop: \"none\", docker: \"none\",
  homebrew: \"none\", backmerge: \"none\", publishInFlight: false}"
check 'the bad release still in flight (no back-merge yet): roll back anyway' "ROLLBACK 0.142.0 0.141.0 $A" "$out"
r ".inflight = {version: \"0.142.1\", branchSha: \"$B\", base: \"$A\", pr: \"open\", prNumber: 10, tag: false,
  artifact: \"none\", onNpm: false, release: \"none\", dmg: false, desktop: \"none\", docker: \"none\",
  homebrew: \"none\", backmerge: \"none\", publishInFlight: false}"
check 'a newer release in flight (this rollback, cut already): refuse a second cut' \
  'REFUSE release v0.142.1 is in flight; a rollback cuts only when nothing newer than v0.142.0 is (if it is this rollback, it advances on its own)' "$out"
r 'del(.rollback)'
check 'rollback with no rollback facts: refuse' 'REFUSE a rollback needs bad_version as X.Y.Z' "$out"

i '.pr = "open"'
check 'release PR open: wait' 'WAIT the release PR #9 for v0.142.0 is open' "$out"
i '.pr = "none"'
check 'branch with no release PR, not at a main commit: wait for a person' \
  'WAIT release/v0.142.0 has no merged release PR and is not at a main commit (cut by hand?)' "$out"
i '.tag = false | .tagGate = "SHIP"'
check 'PR merged, no tag, the gate ships: tag' 'TAG 0.142.0' "$out"
i '.tag = false | .tagGate = "REFUSE no QA GO for v0.142.0 at P x; QA must post it"'
check 'PR merged, no tag, the gate refuses: wait, naming why' \
  "WAIT the tag for v0.142.0 waits for release-gate.sh at P $A: no QA GO for v0.142.0 at P x; QA must post it" "$out"
i '.tag = false'
check 'PR merged, no tag, the gate not asked: wait' "WAIT the tag for v0.142.0 waits for release-gate.sh at P $A: it was not asked" "$out"
# QA's GO alone is missing: release-qa.yml tests the branch tip B, cut at P (DOR-5740).
qg="REFUSE no QA GO for v0.142.0 at P $A; QA must post it for this exact version and full P on a release-ok issue, with its provenance line"
qwait="WAIT the tag for v0.142.0 waits for release-gate.sh at P $A: ${qg#REFUSE }"
i ".tag = false | .tagGate = \"$qg\" | .qaRun = \"none\""
check 'QA GO alone missing, no release-qa run: dispatch it for this version, P and tip' "QA 0.142.0 $A $B" "$out"
i ".tag = false | .tagGate = \"$qg\" | .qaRun = \"none\" | .branchSha = \"$C\""
check '... a pick moved the tip: dispatch for the new tip' "QA 0.142.0 $A $C" "$out"
i ".tag = false | .tagGate = \"$qg\" | .qaRun = \"none\" | .branchSha = \"release\""
check '... a tip that is not a SHA dispatches nothing' "$qwait" "$out"
i ".tag = false | .tagGate = \"$qg\" | .qaRun = \"pending\""
check '... a release-qa run going: wait, no dispatch' "WAIT release-qa for v0.142.0 at P ${A:0:12}, tip ${B:0:12}, is running" "$out"
i ".tag = false | .tagGate = \"$qg\" | .qaRun = \"failure\""
check '... a failed release-qa run: refuse, never dispatch again' "REFUSE release-qa failed for v0.142.0 at P ${A:0:12}, tip ${B:0:12}; see its run" "$out"
i ".tag = false | .tagGate = \"$qg\" | .qaRun = \"success\""
check '... a green run the gate still refuses: the gate answer stands' "$qwait" "$out"
i ".tag = false | .tagGate = \"$qg\""
check '... no release-qa read: the gate answer stands' "$qwait" "$out"
i '.tag = false | .tagGate = "SHIP" | .qaRun = "none"'
check '... the gate ships: tag, whatever the runs say' 'TAG 0.142.0' "$out"
i ".tag = false | .tagGate = \"$qg\" | .qaRun = \"none\" | .base = \"main\""
check '... a P that is not a SHA dispatches nothing' "WAIT the tag for v0.142.0 waits for release-gate.sh at P main: ${qg#REFUSE }" "$out"
i ".tag = false | .tagGate = \"$qg\" | .qaRun = \"none\"" '.rehearse = true'
check '... decided on a rehearsal too (the advance job skips it)' "QA 0.142.0 $A $B" "$out"
i '.tag = false | .tagGate = "SHIP"' '.action = "advance"'
check 'advance moves a release in flight' 'TAG 0.142.0' "$out"
i '.tag = false | .tagGate = "SHIP"' '.hold = "x"'
check 'a hold stops new cuts, not a release in flight' 'TAG 0.142.0' "$out"
i '.onNpm = false'
check 'tagged, artifact green, not on npm: publish' 'PUBLISH 0.142.0' "$out"
i '.onNpm = false | .publishInFlight = true'
check 'a publish already running: wait' 'WAIT a Release Publish run is in progress' "$out"
# Dec 19: npm showed a published version minutes after Release Publish passed,
# and a run in that gap published again. A success waits; after an hour, refuse.
i '.onNpm = false | .publishDone = true | .publishDoneMinutes = 4'
check 'a publish that passed, npm not showing it yet: wait, never publish twice' \
  'WAIT Release Publish for v0.142.0 succeeded; waiting for npm to show it' "$out"
i '.onNpm = false | .publishDone = true | .publishDoneMinutes = 61'
check 'a publish that passed over an hour ago, npm still without it: refuse' \
  'REFUSE Release Publish for v0.142.0 succeeded over an hour ago but npm does not show it' "$out"
i '.onNpm = false | .publishDone = false | .publishDoneMinutes = null'
check 'no publish passed since the artifact run: publish' 'PUBLISH 0.142.0' "$out"
# A failed publish is never retried by itself: it may have published already,
# and each failed run's finish wakes this flow again.
i '.onNpm = false | .publishFailed = "failure"'
check 'wake after a failed publish: refuse, never publish again' \
  'REFUSE Release Publish for v0.142.0 concluded failure; a person re-dispatches it' "$out"
i '.onNpm = false | .publishFailed = "cancelled"'
check 'a cancelled publish: refuse' 'REFUSE Release Publish for v0.142.0 concluded cancelled; a person re-dispatches it' "$out"
i '.onNpm = false | .publishFailed = "failure" | .publishDone = true | .publishDoneMinutes = 4'
check 'a success as well as a failure: wait for npm, as after any success' \
  'WAIT Release Publish for v0.142.0 succeeded; waiting for npm to show it' "$out"
i '.onNpm = false | .publishFailed = "failure" | .publishInFlight = true'
check 'a failure, then a person re-dispatched it and it runs: wait' 'WAIT a Release Publish run is in progress' "$out"
i '.onNpm = false | .artifact = "pending"'
check 'artifact still building: wait' 'WAIT the native artifact build for v0.142.0 is running' "$out"
i '.onNpm = false | .artifact = "none"'
check 'no artifact run yet: wait' 'WAIT no native artifact run for v0.142.0 yet' "$out"
i '.onNpm = false | .artifact = "failure"'
check 'artifact failed: refuse, never publish' 'REFUSE the native artifact build for v0.142.0 concluded failure' "$out"
i '.release = "none" | .dmg = false | .desktop = "none" | .docker = "none" | .homebrew = "none"'
check 'on npm, no GitHub release, no surface run: surfaces' 'SURFACES 0.142.0' "$out"
i '.release = "draft" | .dmg = false | .desktop = "none" | .docker = "none" | .homebrew = "none" | .backmerge = "none"'
check 'S3: a draft release alone is not surfaces done' 'SURFACES 0.142.0' "$out"
i '.release = "draft" | .dmg = false | .desktop = "none" | .docker = "pending" | .backmerge = "none"'
check 'Docker dispatched but no desktop run: surfaces again' 'SURFACES 0.142.0' "$out"
i '.release = "draft" | .dmg = false | .desktop = "pending" | .docker = "none" | .backmerge = "none"'
check 'desktop dispatched but no Docker run: surfaces again' 'SURFACES 0.142.0' "$out"
i '.release = "none" | .dmg = false | .desktop = "pending" | .docker = "pending" | .homebrew = "none" | .backmerge = "none"'
check 'both surfaces running (a draft this token cannot see): back-merge, not surfaces' 'BACKMERGE 0.142.0' "$out"
i '.release = "draft" | .dmg = false | .desktop = "failure" | .docker = "success" | .homebrew = "none" | .backmerge = "none"'
check 'a failed desktop run is owed (release-watch), not retried: back-merge' 'BACKMERGE 0.142.0' "$out"
i '.homebrew = "none" | .backmerge = "none"'
check 'published with its .dmg, no Homebrew run: Homebrew before the back-merge' 'HOMEBREW 0.142.0' "$out"
i '.homebrew = "none"'
check 'published while the back-merge PR is open: Homebrew' 'HOMEBREW 0.142.0' "$out"
i '.homebrew = "none" | .dmg = false | .backmerge = "none"'
check 'published with no .dmg: no Homebrew, back-merge' 'BACKMERGE 0.142.0' "$out"
i '.homebrew = "none" | .release = "draft" | .dmg = false'
check 'still a draft: no Homebrew' 'WAIT the v0.142.0 back-merge PR is open' "$out"
i '.backmerge = "none"'
check 'released, no back-merge: back-merge' 'BACKMERGE 0.142.0' "$out"
i '.'
check 'back-merge open: wait' 'WAIT the v0.142.0 back-merge PR is open' "$out"
d '.homebrewOwed = "0.141.0"'
check 'the latest release, back-merged, owes Homebrew: Homebrew before the cut' 'HOMEBREW 0.141.0' "$out"
d '.homebrewOwed = "0.141.0" | .hold = "x"'
check 'a hold stops cuts, not the Homebrew of a release already out' 'HOMEBREW 0.141.0' "$out"
d '.homebrewOwed = "0.141.0" | .action = "advance"'
check 'advance finishes the Homebrew of the latest release' 'HOMEBREW 0.141.0' "$out"
d '.homebrewOwed = "v0.141.0"'
check 'a malformed owed version is ignored' CUT "$out"

# The slot (daily-release.yml's `due`) gates a new cut only: a release in
# flight advances on every trusted wake, slot or not.
d '.slotDue = false'
check 'nothing in flight, the slot not due or used: no cut' "NONE today's slot is not due or already used" "$out"
d '.slotDue = true'
check 'nothing in flight, the slot due: cut' CUT "$out"
d '.slotDue = false | .hold = "x"'
check 'the slot not due outranks a hold: one quiet NONE' "NONE today's slot is not due or already used" "$out"
i '.tag = false | .tagGate = "SHIP"' '.slotDue = false'
check 'the slot not due: a release in flight still tags' 'TAG 0.142.0' "$out"
i '.onNpm = false' '.slotDue = false'
check 'the slot not due: a release in flight still publishes' 'PUBLISH 0.142.0' "$out"
i '.backmerge = "none"' '.slotDue = false'
check 'the slot not due: a release in flight still back-merges' 'BACKMERGE 0.142.0' "$out"
i ".pr = \"none\" | .branchSha = \"$A\"" '.slotDue = false'
check 'the slot not due: a cut that stopped half way still resumes' "RESUME 0.142.0 $A" "$out"
d '.homebrewOwed = "0.141.0" | .slotDue = false'
check 'the slot not due: the latest release still gets its Homebrew' 'HOMEBREW 0.141.0' "$out"

# No loop (DOR-5739): an app-dispatched run wakes this workflow when it ends,
# and any wake can come while it still runs. A wake right after each dispatch,
# that run still going, dispatches nothing again.
redispatch() { [[ "$out" =~ ^(TAG|PUBLISH|SURFACES|HOMEBREW)\  ]] && echo "yes: $out" || echo no; }
i '.onNpm = false | .artifact = "pending"'
check 'wake after TAG, the artifact build running: wait, no dispatch' \
  'no WAIT the native artifact build for v0.142.0 is running' "$(redispatch) $out"
i '.onNpm = false | .artifact = "success" | .publishInFlight = true'
check 'wake after PUBLISH, Release Publish running: wait, no dispatch' \
  'no WAIT a Release Publish run is in progress' "$(redispatch) $out"
i '.release = "draft" | .dmg = false | .desktop = "pending" | .docker = "pending" | .homebrew = "none" | .backmerge = "none"'
check 'wake after SURFACES, both surface runs going: the next step, no dispatch' 'no BACKMERGE 0.142.0' "$(redispatch) $out"
i '.homebrew = "ran" | .backmerge = "none"'
check 'wake after HOMEBREW, its run going (a running run counts as ran): the next step' 'no BACKMERGE 0.142.0' "$(redispatch) $out"
i '.homebrew = "ran"'
check 'wake after HOMEBREW, back-merge open: wait, no dispatch' 'no WAIT the v0.142.0 back-merge PR is open' "$(redispatch) $out"

echo 'not json' >"$tmp/f.json"
"$SCRIPT" decide "$tmp/f.json" >/dev/null 2>&1
check 'unreadable facts: exit 2' 2 "$?"

# --- facts, through a stubbed gh and npm ---
cat >"$tmp/gh" <<'EOF'
#!/usr/bin/env bash
# Log every call with the token it carries ([app] for APP_TOKEN, [wf] for the
# workflow token), and any --input body in $GH_LOG.input.
tok=other
[ "${GH_TOKEN:-}" = app-token ] && tok=app
[ "${GH_TOKEN:-}" = wf-token ] && tok=wf
[ -z "${GH_TOKEN:-}" ] && tok=none
printf '[%s] %s\n' "$tok" "$*" >>"$GH_LOG"
args=("$@")
filter=''
for ((i = 0; i < ${#args[@]}; i++)); do
  [ "${args[$i]}" = --jq ] && filter=${args[$((i + 1))]}
  [ "${args[$i]}" = --body-file ] && cat "${args[$((i + 1))]}" >"$GH_LOG.body"
  if [ "${args[$i]}" = --input ]; then
    if [ "${args[$((i + 1))]}" = - ]; then cat >>"$GH_LOG.input"; else cat "${args[$((i + 1))]}" >>"$GH_LOG.input"; fi
    echo >>"$GH_LOG.input"
  fi
done
case "$1 $2" in
  "workflow run" | "pr create" | "pr merge")
    [ "${GH_FAIL:-}" = "$1 $2" ] && exit 1
    [ "$1 $2" = "pr create" ] && echo "https://github.com/made-up/repo/pull/77"
    exit 0
    ;;
esac
# Print a --jq result the way gh does: a string raw, a null as an empty line
# (`jq -r` alone prints "null"), anything else as compact JSON (#4434).
gh_jq() {
  jq -rc "($1
) | if . == null then \"\" else . end" "${@:2}"
}
case "$*" in
  *"--method POST repos/"*"/releases "*) f=release_post ;;
  *"--method PATCH repos/"*"/releases/"*) f=release_patch ;;
  *"--method POST repos/"*"/issues "*) f=issue_post ;;
  *"/contents/VERSION?ref=main"*) f=version ;;
  *"/contents/VERSION?ref="*) f=version_${2##*ref=} ;; # VERSION at a commit: version_<sha>
  *"/contents/CHANGELOG.md"*) f=changelog ;;
  *"/releases/latest"*) f=latest ;;
  *"/releases/tags/"*) f=releasetag ;;
  *"/matching-refs/heads/release/v"*) f=branches ;;
  *"/matching-refs/tags/"*) f=tags ;;
  *"/git/ref/heads/release/v"*) f=tip ;;
  *"/git/ref/tags/v"*) f=tagref ;;
  *"/git/tags/"*) f=tagobj ;;
  *"/git/commits/"*) f=rcommit; [ -f "$FX/rcommit_${2##*/}" ] && f=rcommit_${2##*/} ;;
  *"/compare/main...v"*) f=comparetag ;;
  *"/compare/main..."*) f=compare ;;
  *"/compare/"*) f=comparebr; c=${2##*/compare/} && [ -f "$FX/comparebr_${c%%\?*}" ] && f=comparebr_${c%%\?*} ;;
  *"/issues?state=open"*) f=openissues ;;
  *"/issues?"*) f=holds ;;
  *"/pulls?state=all&base="*) f=releaseprs ;;
  *"/pulls?state=all&head="*) f=backmerge ;;
  *"browser-native-release-artifact.yml/runs"*) f=artifact ;;
  *"release-publish.yml/runs"*) f=publish ;;
  *"desktop-release.yml/runs"*) f=desktopruns ;;
  *"publish-docker.yml/runs"*) f=dockerruns ;;
  *"update-homebrew.yml/runs"*) f=homebrewruns ;;
  *"/releases?"*) f=releases ;;
  *"/commits?sha=main"*) f=commits ;;
  *"browser-test.yml/runs"*) f=fullruns ;;
  *"/test.yml/runs"*) f=fullruns ;;
  *) exit 1 ;;
esac
[ -f "$FX/$f" ] || exit 1
[ -n "$filter" ] || { cat "$FX/$f"; exit 0; }
# Like the real gh (Nov 25: the hold lookup read gh's empty answer for null as
# unreadable and refused every day, #4429).
gh_jq "$filter" "$FX/$f"
EOF
cat >"$tmp/npm" <<'EOF'
#!/usr/bin/env bash
printf 'npm %s\n' "$*" >>"$GH_LOG"
case "$*" in 'view dorkos versions --json') f=npmversions ;; 'view dorkos dist-tags.latest') f=npmlatest ;; *) f='' ;; esac
if [ -n "$f" ]; then [ -f "$FX/$f" ] && cat "$FX/$f"; exit $?; fi
case "${NPM_ANSWER:-missing}" in
  missing) echo 'npm error code E404' >&2; exit 1 ;;
  broken) echo 'npm error code ECONNRESET' >&2; exit 1 ;;
  *) echo "$NPM_ANSWER" ;;
esac
EOF
chmod +x "$tmp/gh" "$tmp/npm"
mkdir -p "$tmp/fx"
export GH="$tmp/gh" NPM="$tmp/npm" GH_LOG="$tmp/gh.log" REPO=made-up/repo FX=$tmp/fx NOW=2026-11-24T15:00:00Z
b64() { printf '%s' "$1" | base64 | tr -d '\n'; }
# A stub release gate: SHIP for a P listed in $FX/ship; a QA GO refusal for one
# in $FX/signoffs (SIGNOFF_REFUSAL changes it); anything else refuses.
cat >"$tmp/gate" <<'EOF'
#!/usr/bin/env bash
printf 'gate %s\n' "$*" >>"$GH_LOG"
case "$1" in
  facts) echo "{\"p\":\"$3\",\"v\":\"$2\"}"; [ "$3" != "${GATE_UNREADABLE:-}" ] || exit 2 ;;
  decide) p=$(jq -r .p "$2") v=$(jq -r .v "$2")
    # GATE_SHIP_VERSION: only a RELEASE-OK for that version covers the range.
    if [ -n "${GATE_SHIP_VERSION:-}" ] && [ "$v" != "$GATE_SHIP_VERSION" ]; then
      echo "REFUSE Security has not reviewed #9 at the merged head; a Security RELEASE-OK for v$v at P ${p:0:12} overrides"
    # $FX/pmgo: a P whose range holds #77, merged as $FX/pmgo-squash with no PM GO.
    elif [ -f "$FX/pmgo" ] && grep -qxF "$p" "$FX/pmgo"; then
      s=$(cat "$FX/pmgo-squash")
      echo "REFUSE no PM GO for #77 at its merged head 1212121212121212121212121212121212121212 (PM text: privacy-telemetry), merged as $s; the PM posts \`dorkos-pm-go v1 repo=made-up/repo pr=77 head=1212121212121212121212121212121212121212\` on #77 with its provenance line, or the cut takes a P before ${s:0:12}"
    elif grep -qxF "$p" "$FX/ship"; then echo SHIP
    elif [ -f "$FX/signoffs" ] && grep -qxF "$p" "$FX/signoffs"; then echo "REFUSE ${SIGNOFF_REFUSAL:-no QA GO} for v${GATE_GO_VERSION:-0.141.0} at P $p; QA must post it for this exact version and full P on a release-ok issue, with its provenance line"
    else echo "REFUSE required check typecheck has no merge-queue run on P ${p:0:12}"; fi ;;
  # release-qa.yml's newest run for the version and P, from $FX/qarun.
  qa-run) [ -f "$FX/qarun" ] || exit 2; cat "$FX/qarun" ;;
esac
EOF
export GATE="$tmp/gate"
fx_base() {
  rm -f "$tmp/fx"/*
  echo "{\"content\":\"$(b64 $'0.141.0\n')\"}" >"$tmp/fx/version"
  # npm's latest 0.141.0; tag v0.141.0 at $D, the tip of release/v0.141.0, the
  # commit that made VERSION 0.141.0 (its one parent $A reads 0.140.1).
  echo 0.141.0 >"$tmp/fx/npmlatest"
  echo '[{"ref":"refs/tags/v0.141.0"}]' >"$tmp/fx/tags"
  echo "{\"object\":{\"type\":\"commit\",\"sha\":\"$D\"}}" >"$tmp/fx/tagref"
  echo "{\"parents\":[{\"sha\":\"$A\"}],\"message\":\"chore(release): v0.141.0\"}" >"$tmp/fx/rcommit"
  echo "{\"content\":\"$(b64 $'0.141.0\n')\"}" >"$tmp/fx/version_$D"
  echo "{\"content\":\"$(b64 $'0.140.1\n')\"}" >"$tmp/fx/version_$A"
  echo '[]' >"$tmp/fx/releases"
  echo '[]' >"$tmp/fx/holds"
  echo '{"workflow_runs":[]}' >"$tmp/fx/desktopruns"
  echo '{"workflow_runs":[]}' >"$tmp/fx/dockerruns"
  echo '{"workflow_runs":[]}' >"$tmp/fx/homebrewruns"
  echo "[{\"ref\":\"refs/heads/release/v0.140.1\",\"object\":{\"sha\":\"$C\"}},{\"ref\":\"refs/heads/release/v0.141.0\",\"object\":{\"sha\":\"$D\"}}]" >"$tmp/fx/branches"
}
facts() {
  : >"$GH_LOG"
  "$SCRIPT" facts >"$tmp/facts.json" 2>"$tmp/err"
}

fx_base
facts
check 'facts exits 0' 0 "$?"
check 'old release branches are not in flight' null "$(jq -c .inflight "$tmp/facts.json")"
check 'main VERSION read and trimmed' 0.141.0 "$(jq -r .mainVersion "$tmp/facts.json")"
check "previous is npm's latest, its tag agreeing" '0.141.0 null' "$(jq -r '"\(.previous) \(.previousWhy)"' "$tmp/facts.json")"
check 'action defaults to cut' cut "$(jq -r .action "$tmp/facts.json")"
check 'facts end to end: cut' CUT "$("$SCRIPT" decide "$tmp/facts.json")"
check 'slotDue defaults to true (a dispatch, an old caller)' true "$(jq -r .slotDue "$tmp/facts.json")"
SLOT_DUE=false "$SCRIPT" facts >"$tmp/facts-slot.json" 2>/dev/null
check 'SLOT_DUE=false reaches the facts: no cut' "false NONE today's slot is not due or already used" \
  "$(jq -r .slotDue "$tmp/facts-slot.json") $("$SCRIPT" decide "$tmp/facts-slot.json")"
check 'nothing in flight: no in-flight reads' no "$(grep -qE 'compare|npm view dorkos@' "$GH_LOG" && echo yes || echo no)"

# One release in flight: the newest branch above main VERSION.
echo "[{\"ref\":\"refs/heads/release/v0.141.0\",\"object\":{\"sha\":\"$D\"}},{\"ref\":\"refs/heads/release/v0.142.0\",\"object\":{\"sha\":\"$B\"}},{\"ref\":\"refs/heads/release/v0.141.1\",\"object\":{\"sha\":\"$C\"}},{\"ref\":\"refs/heads/release/vbogus\",\"object\":{\"sha\":\"$C\"}}]" >"$tmp/fx/branches"
echo "{\"merge_base_commit\":{\"sha\":\"$A\"}}" >"$tmp/fx/compare"
# The release PR from this repository's release-commit/v0.142.0, and a fork's
# open PR into the same branch, which is not the release PR (companion S1).
echo '[{"number":8,"state":"closed","merged_at":null,"head":{"ref":"release-commit/v0.142.0","repo":{"full_name":"made-up/repo"}}},
  {"number":9,"state":"closed","merged_at":"2026-11-24T15:20:00Z","head":{"ref":"release-commit/v0.142.0","repo":{"full_name":"made-up/repo"}}},
  {"number":10,"state":"open","merged_at":null,"head":{"ref":"release-commit/v0.142.0","repo":{"full_name":"stranger/repo"}}},
  {"number":11,"state":"open","merged_at":null,"head":{"ref":"my-fix","repo":{"full_name":"made-up/repo"}}}]' >"$tmp/fx/releaseprs"
echo '[]' >"$tmp/fx/tags"
echo '{"workflow_runs":[]}' >"$tmp/fx/artifact"
echo '{"workflow_runs":[{"status":"completed"}]}' >"$tmp/fx/publish"
echo '[{"tag_name":"v0.141.0"}]' >"$tmp/fx/releases"
echo '[]' >"$tmp/fx/backmerge"
printf '%s\n' "$A" >"$tmp/fx/ship"
facts
check 'the newest release branch above main is in flight' 0.142.0 "$(jq -r .inflight.version "$tmp/facts.json")"
check 'before TAG it asks the gate for this version at P with the branch tip' yes \
  "$(grep -qF "gate facts 0.142.0 $A $B" "$GH_LOG" && echo yes || echo no)"
check '... and records its answer' SHIP "$(jq -r .inflight.tagGate "$tmp/facts.json")"
check 'its branch sha' "$B" "$(jq -r .inflight.branchSha "$tmp/facts.json")"
check 'its base is the merge base with main' "$A" "$(jq -r .inflight.base "$tmp/facts.json")"
check 'a merged release PR is found among closed ones' 'merged 9' "$(jq -r '"\(.inflight.pr) \(.inflight.prNumber)"' "$tmp/facts.json")"
check 'S1: the release PR lookup asks for this owner'"'"'s release-commit branch' yes \
  "$(grep -qF 'pulls?state=all&base=release/v0.142.0&head=made-up:release-commit/v0.142.0&per_page=100' "$GH_LOG" && echo yes || echo no)"
check 'S1: a fork PR into the release branch is not the release PR (no WAIT on it)' 'TAG 0.142.0' "$("$SCRIPT" decide "$tmp/facts.json")"
check 'npm E404 is not on npm, not unreadable' 'false []' "$(jq -c '"\(.inflight.onNpm) \(.unreadable)"' -r "$tmp/facts.json")"
check 'in flight, no tag: tag' 'TAG 0.142.0' "$("$SCRIPT" decide "$tmp/facts.json")"
: >"$tmp/fx/ship"
printf '%s\n' "$A" >"$tmp/fx/signoffs"
facts
check 'in flight, no tag, no QA GO for P: no tag' \
  "WAIT the tag for v0.142.0 waits for release-gate.sh at P $A: no QA GO for v0.141.0 at P $A; QA must post it for this exact version and full P on a release-ok issue, with its provenance line" \
  "$("$SCRIPT" decide "$tmp/facts.json")"
check '... a GO refusal for another version reads no release-qa runs' no "$(grep -q 'gate qa-run' "$GH_LOG" && echo yes || echo no)"
# The gate refuses for QA's GO alone, for this version and P (DOR-5740).
export GATE_GO_VERSION=0.142.0
echo none >"$tmp/fx/qarun"
facts
check 'QA GO alone missing: it reads the release-qa runs for this version, P and branch tip' yes \
  "$(grep -qxF "gate qa-run 0.142.0 $A $B" "$GH_LOG" && echo yes || echo no)"
check '... the same tip the gate was asked about' yes "$(grep -qxF "gate facts 0.142.0 $A $B" "$GH_LOG" && echo yes || echo no)"
check '... none: dispatch release-qa for that tip' "none QA 0.142.0 $A $B" "$(jq -r .inflight.qaRun "$tmp/facts.json") $("$SCRIPT" decide "$tmp/facts.json")"
echo pending >"$tmp/fx/qarun"
facts
check '... pending: wait' "WAIT release-qa for v0.142.0 at P ${A:0:12}, tip ${B:0:12}, is running" "$("$SCRIPT" decide "$tmp/facts.json")"
echo failure >"$tmp/fx/qarun"
facts
check '... failure: refuse' "REFUSE release-qa failed for v0.142.0 at P ${A:0:12}, tip ${B:0:12}; see its run" "$("$SCRIPT" decide "$tmp/facts.json")"
echo started >"$tmp/fx/qarun"
facts
check '... an answer that is not one of the four is unreadable' 'REFUSE unreadable: release-qa runs' "$("$SCRIPT" decide "$tmp/facts.json")"
rm "$tmp/fx/qarun"
facts
check '... an unreadable run list refuses' 'REFUSE unreadable: release-qa runs' "$("$SCRIPT" decide "$tmp/facts.json")"
unset GATE_GO_VERSION
rm "$tmp/fx/signoffs"
check 'facts makes no write call' no "$(grep -qE -- '--method|-X |-f ' "$GH_LOG" && echo yes || echo no)"

echo '[{"ref":"refs/tags/v0.142.0"}]' >"$tmp/fx/tags"
echo '{"workflow_runs":[{"created_at":"2026-11-24T15:30:00Z","status":"completed","conclusion":"failure"},{"created_at":"2026-11-24T16:00:00Z","status":"completed","conclusion":"success"}]}' >"$tmp/fx/artifact"
facts
check 'the newest artifact run counts' success "$(jq -r .inflight.artifact "$tmp/facts.json")"
check 'tagged and artifact green: publish' 'PUBLISH 0.142.0' "$("$SCRIPT" decide "$tmp/facts.json")"
# A wake right after TAG, the dispatched artifact build still running.
echo '{"workflow_runs":[{"created_at":"2026-11-24T16:00:00Z","status":"completed","conclusion":"success"},{"created_at":"2026-11-24T16:30:00Z","status":"in_progress","conclusion":null}]}' >"$tmp/fx/artifact"
facts
check 'wake after TAG, the newest artifact run still going: wait, no dispatch' \
  'pending WAIT the native artifact build for v0.142.0 is running' \
  "$(jq -r .inflight.artifact "$tmp/facts.json") $("$SCRIPT" decide "$tmp/facts.json")"
echo '{"workflow_runs":[{"created_at":"2026-11-24T15:30:00Z","status":"completed","conclusion":"failure"},{"created_at":"2026-11-24T16:00:00Z","status":"completed","conclusion":"success"}]}' >"$tmp/fx/artifact"
echo '{"workflow_runs":[{"status":"in_progress"},{"status":"completed"}]}' >"$tmp/fx/publish"
facts
check 'a running publish is seen' 'WAIT a Release Publish run is in progress' "$("$SCRIPT" decide "$tmp/facts.json")"
# Release Publish run titles name no version: a success created after this
# version's newest artifact run (16:00) is this version's publish.
echo '{"workflow_runs":[{"created_at":"2026-11-24T15:40:00Z","updated_at":"2026-11-24T15:50:00Z","status":"completed","conclusion":"success"},
  {"created_at":"2026-11-24T16:10:00Z","updated_at":"2026-11-24T16:20:00Z","status":"completed","conclusion":"success"}]}' >"$tmp/fx/publish"
NOW=2026-11-24T16:25:00Z facts
check 'a publish that passed after the artifact run is seen, with its age' 'true 2026-11-24T16:20:00Z 5' \
  "$(jq -r '"\(.inflight.publishDone) \(.inflight.publishDoneAt) \(.inflight.publishDoneMinutes)"' "$tmp/facts.json")"
check '... and waits for npm' 'WAIT Release Publish for v0.142.0 succeeded; waiting for npm to show it' "$("$SCRIPT" decide "$tmp/facts.json")"
NOW=2026-11-24T17:30:00Z facts
check '... over an hour later, refuses' \
  'REFUSE Release Publish for v0.142.0 succeeded over an hour ago but npm does not show it' "$("$SCRIPT" decide "$tmp/facts.json")"
echo '{"workflow_runs":[{"created_at":"2026-11-24T15:40:00Z","updated_at":"2026-11-24T15:50:00Z","status":"completed","conclusion":"success"}]}' >"$tmp/fx/publish"
facts
check 'a publish that passed before the artifact run is not this version'"'"'s' 'false PUBLISH 0.142.0' \
  "$(jq -r .inflight.publishDone "$tmp/facts.json") $("$SCRIPT" decide "$tmp/facts.json")"
# A failed publish created after the artifact run (16:00): refuse; an older one
# (another version's) does not count; a success after the failure waits for npm.
echo '{"workflow_runs":[{"id":2,"created_at":"2026-11-24T16:10:00Z","updated_at":"2026-11-24T16:20:00Z","status":"completed","conclusion":"failure"}]}' >"$tmp/fx/publish"
facts
check 'facts: a failed publish after the artifact run: refuse' \
  'failure REFUSE Release Publish for v0.142.0 concluded failure; a person re-dispatches it' \
  "$(jq -r .inflight.publishFailed "$tmp/facts.json") $("$SCRIPT" decide "$tmp/facts.json")"
echo '{"workflow_runs":[{"id":2,"created_at":"2026-11-24T16:10:00Z","updated_at":"2026-11-24T16:20:00Z","status":"completed","conclusion":"timed_out"}]}' >"$tmp/fx/publish"
facts
check 'facts: a publish that timed out: refuse' \
  'REFUSE Release Publish for v0.142.0 concluded timed_out; a person re-dispatches it' "$("$SCRIPT" decide "$tmp/facts.json")"
echo '{"workflow_runs":[{"id":1,"created_at":"2026-11-24T15:40:00Z","updated_at":"2026-11-24T15:50:00Z","status":"completed","conclusion":"failure"}]}' >"$tmp/fx/publish"
facts
check 'facts: a failed publish before the artifact run is not this version'"'"'s' 'null PUBLISH 0.142.0' \
  "$(jq -r .inflight.publishFailed "$tmp/facts.json") $("$SCRIPT" decide "$tmp/facts.json")"
echo '{"workflow_runs":[{"id":2,"created_at":"2026-11-24T16:10:00Z","updated_at":"2026-11-24T16:20:00Z","status":"completed","conclusion":"failure"},
  {"id":3,"created_at":"2026-11-24T16:30:00Z","updated_at":"2026-11-24T16:40:00Z","status":"completed","conclusion":"success"}]}' >"$tmp/fx/publish"
NOW=2026-11-24T16:45:00Z facts
check 'facts: a success after a failure waits for npm' 'null WAIT Release Publish for v0.142.0 succeeded; waiting for npm to show it' \
  "$(jq -r .inflight.publishFailed "$tmp/facts.json") $("$SCRIPT" decide "$tmp/facts.json")"
echo '{"workflow_runs":[{"created_at":"2026-11-24T16:10:00Z","updated_at":"yesterday","status":"completed","conclusion":"success"}]}' >"$tmp/fx/publish"
facts
check 'a publish success with no readable time is unreadable' 'REFUSE unreadable: Release Publish runs' "$("$SCRIPT" decide "$tmp/facts.json")"
echo '{"workflow_runs":[{"status":"completed"}]}' >"$tmp/fx/publish"

NPM_ANSWER=0.142.0 facts
check 'on npm, no GitHub release: surfaces' 'SURFACES 0.142.0' "$("$SCRIPT" decide "$tmp/facts.json")"
check 'the desktop run is looked up among dispatches on main' yes \
  "$(grep -qF 'actions/workflows/desktop-release.yml/runs?event=workflow_dispatch&branch=main&per_page=50' "$GH_LOG" && echo yes || echo no)"
# S3: a draft made, but only Docker dispatched: the surfaces are not done.
echo '[{"tag_name":"v0.142.0","draft":true,"published_at":null,"assets":[]}]' >"$tmp/fx/releases"
echo '{"workflow_runs":[{"display_title":"Publish Docker Image v0.142.0","status":"in_progress","created_at":"2026-11-24T16:00:00Z","id":1}]}' >"$tmp/fx/dockerruns"
NPM_ANSWER=0.142.0 facts
check 'S3: a draft and a Docker run, no desktop run: surfaces' 'SURFACES 0.142.0' "$("$SCRIPT" decide "$tmp/facts.json")"
check 'the draft and the running Docker build are read' 'draft none pending' "$(jq -r '"\(.inflight.release) \(.inflight.desktop) \(.inflight.docker)"' "$tmp/facts.json")"
# A desktop run for another tag, or a rehearsal of this one, does not count.
echo '{"workflow_runs":[{"display_title":"Desktop Release v0.141.0","status":"completed","conclusion":"success","created_at":"2026-11-23T16:00:00Z","id":1},
  {"display_title":"Desktop Release v0.142.0 (rehearsal)","status":"completed","conclusion":"success","created_at":"2026-11-24T16:00:00Z","id":2}]}' >"$tmp/fx/desktopruns"
NPM_ANSWER=0.142.0 facts
check 'a desktop run for another tag or a rehearsal is no run for the tag' none "$(jq -r .inflight.desktop "$tmp/facts.json")"
echo '{"workflow_runs":[{"display_title":"Desktop Release v0.142.0","status":"completed","conclusion":"failure","created_at":"2026-11-24T16:00:00Z","id":3},
  {"display_title":"Desktop Release v0.142.0","status":"in_progress","created_at":"2026-11-24T17:00:00Z","id":4}]}' >"$tmp/fx/desktopruns"
NPM_ANSWER=0.142.0 facts
check 'the newest desktop run for the tag counts' pending "$(jq -r .inflight.desktop "$tmp/facts.json")"
check 'both surfaces dispatched, still a draft: back-merge' 'BACKMERGE 0.142.0' "$("$SCRIPT" decide "$tmp/facts.json")"
check 'no Homebrew read before the release is published' no "$(grep -qF 'update-homebrew.yml' "$GH_LOG" && echo yes || echo no)"
# Published by desktop-release.yml, with its .dmg.
echo '[{"tag_name":"v0.142.0","draft":false,"published_at":"2026-11-24T17:30:00Z","assets":[{"name":"DorkOS-0.142.0-arm64.dmg"},{"name":"latest-mac.yml"}]}]' >"$tmp/fx/releases"
NPM_ANSWER=0.142.0 facts
check 'published with its .dmg, no Homebrew run since: Homebrew' 'HOMEBREW 0.142.0' "$("$SCRIPT" decide "$tmp/facts.json")"
check 'Homebrew runs are read from the publish time on' yes \
  "$(grep -qF 'update-homebrew.yml/runs?event=workflow_dispatch&branch=main&created=%3E%3D2026-11-24T17:30:00Z&per_page=1' "$GH_LOG" && echo yes || echo no)"
check 'Homebrew runs are read whatever their status (a running one counts)' no \
  "$(grep -F 'update-homebrew.yml/runs' "$GH_LOG" | grep -F 'status=' >/dev/null && echo yes || echo no)"
# A wake right after HOMEBREW, the dispatched run still going: it counts as ran.
echo '{"workflow_runs":[{"id":9,"status":"in_progress","conclusion":null}]}' >"$tmp/fx/homebrewruns"
NPM_ANSWER=0.142.0 facts
check 'wake after HOMEBREW, its run still going: the next step, no dispatch' 'ran BACKMERGE 0.142.0' \
  "$(jq -r .inflight.homebrew "$tmp/facts.json") $("$SCRIPT" decide "$tmp/facts.json")"
echo '{"workflow_runs":[{"id":9}]}' >"$tmp/fx/homebrewruns"
NPM_ANSWER=0.142.0 facts
check 'released, Homebrew ran, no back-merge: back-merge' 'BACKMERGE 0.142.0' "$("$SCRIPT" decide "$tmp/facts.json")"
check 'the back-merge PR lookup is namespaced to this owner' yes "$(grep -qF 'pulls?state=all&head=made-up:release-backmerge/v0.142.0' "$GH_LOG" && echo yes || echo no)"
echo '[{"number":5,"state":"open","merged_at":null,"base":{"ref":"main","repo":{"id":1}},"head":{"ref":"release-backmerge/v0.142.0","repo":{"id":2}}}]' >"$tmp/fx/backmerge"
NPM_ANSWER=0.142.0 facts
check 'a back-merge PR from another repository is not the back-merge' none "$(jq -r .inflight.backmerge "$tmp/facts.json")"
echo '[{"number":5,"state":"closed","merged_at":null,"base":{"ref":"main","repo":{"id":1}},"head":{"ref":"release-backmerge/v0.142.0","repo":{"id":1}}},{"number":6,"state":"open","merged_at":null,"base":{"ref":"main","repo":{"id":1}},"head":{"ref":"release-backmerge/v0.142.0","repo":{"id":1}},"user":{"login":"dalton","type":"User"}}]' >"$tmp/fx/backmerge"
NPM_ANSWER=0.142.0 facts
check 'an open back-merge is seen' open "$(jq -r .inflight.backmerge "$tmp/facts.json")"
rm "$tmp/fx/desktopruns"
NPM_ANSWER=0.142.0 facts
check 'unreadable desktop runs refuse rather than dispatch again' 'REFUSE unreadable: desktop release runs' "$("$SCRIPT" decide "$tmp/facts.json")"
echo '{"workflow_runs":[]}' >"$tmp/fx/desktopruns"

NPM_ANSWER=broken facts
check 'an npm error that is not E404 is unreadable' '["npm"]' "$(jq -c .unreadable "$tmp/facts.json")"
check 'and decide refuses on it' 'REFUSE unreadable: npm' "$("$SCRIPT" decide "$tmp/facts.json")"
rm "$tmp/fx/publish"
facts
check 'facts still exits 0 when a read fails' 0 "$?"
check 'a failed read is listed' true "$(jq '.unreadable | index("Release Publish runs") != null' "$tmp/facts.json")"
fx_base
echo '{"content":"bm90IGEgdmVyc2lvbg=="}' >"$tmp/fx/version"
facts
check 'a VERSION that is not semver is unreadable' '["main VERSION"]' "$(jq -c .unreadable "$tmp/facts.json")"
ACTION=advance DAILY_RELEASE_HOLD='bad day' facts
check 'ACTION and DAILY_RELEASE_HOLD come from the env' 'advance bad day' "$(jq -r '"\(.action) \(.hold)"' "$tmp/facts.json")"

# The hold a rollback opens: an open issue labelled release-hold.
fx_base
check 'no open release-hold issue: no hold' null "$(facts; jq -c .holdIssue "$tmp/facts.json")"
check 'the hold is read by label, open only' yes "$(grep -qF 'issues?labels=release-hold&state=open' "$GH_LOG" && echo yes || echo no)"
echo '[{"number":77,"title":"Release hold: v0.142.0 was rolled back","body":"x"}]' >"$tmp/fx/holds"
facts
check 'an open release-hold issue is the hold' '{"number":77,"title":"Release hold: v0.142.0 was rolled back"}' "$(jq -c .holdIssue "$tmp/facts.json")"
check 'hold set: the next daily cut waits' 'WAIT the release-hold issue #77 is open: Release hold: v0.142.0 was rolled back' "$("$SCRIPT" decide "$tmp/facts.json")"
echo '[]' >"$tmp/fx/holds"
facts
check 'hold cleared (issue closed): the cut proceeds' CUT "$("$SCRIPT" decide "$tmp/facts.json")"
rm "$tmp/fx/holds"
facts
check 'an unreadable hold refuses rather than cut past it' '["release-hold issues"]' "$(jq -c .unreadable "$tmp/facts.json")"
echo '[]' >"$tmp/fx/holds"
check 'a cut makes no rollback reads' no "$(grep -qE 'versions|compare/main...v' "$GH_LOG" && echo yes || echo no)"

# Rollback facts: npm's versions and the commit the release before was cut at.
echo '["0.140.0","0.141.0-rc.1","0.142.0","0.141.0"]' >"$tmp/fx/npmversions"
echo "{\"merge_base_commit\":{\"sha\":\"$A\"},\"ahead_by\":1}" >"$tmp/fx/comparetag"
echo "{\"content\":\"$(b64 $'0.142.0\n')\"}" >"$tmp/fx/version"
ACTION=rollback BAD_VERSION=0.142.0 facts
check 'rollback facts: newest and the version before, prereleases skipped' \
  "{\"bad\":\"0.142.0\",\"newest\":\"0.142.0\",\"prev\":\"0.141.0\",\"pPrev\":\"$A\",\"aheadBy\":1}" "$(jq -c .rollback "$tmp/facts.json")"
check 'P_prev is the merge base of tag v<prev> with main' yes "$(grep -qF 'compare/main...v0.141.0' "$GH_LOG" && echo yes || echo no)"
check 'rollback of the newest, end to end: cut at P_prev' "ROLLBACK 0.142.0 0.141.0 $A" "$("$SCRIPT" decide "$tmp/facts.json")"
check 'rollback facts make no write call' no "$(grep -qE -- '--method|-X |-f ' "$GH_LOG" && echo yes || echo no)"
ACTION=rollback BAD_VERSION=0.141.0 facts
check 'bad_version not the newest, end to end: refuse' \
  'REFUSE 0.141.0 is not the newest published version (npm has 0.142.0); only the newest can be rolled back' "$("$SCRIPT" decide "$tmp/facts.json")"
rm "$tmp/fx/comparetag"
ACTION=rollback BAD_VERSION=0.142.0 facts
check 'no tag for the release before (unknown P_prev), end to end: refuse' \
  'REFUSE the commit v0.141.0 was cut at is unknown (no tag v0.141.0, or GitHub could not compare it with main)' "$("$SCRIPT" decide "$tmp/facts.json")"
echo '"0.142.0"' >"$tmp/fx/npmversions"
ACTION=rollback BAD_VERSION=0.142.0 facts
check 'a package with one version has nothing to roll back to' 'REFUSE npm has no version before 0.142.0 to roll back to' "$("$SCRIPT" decide "$tmp/facts.json")"
rm "$tmp/fx/npmversions"
ACTION=rollback BAD_VERSION=0.142.0 facts
check 'npm versions unreadable: refuse' 'REFUSE unreadable: npm versions' "$("$SCRIPT" decide "$tmp/facts.json")"
fx_base

# --- pick, through the stubbed gh and the stub gate ---
# Main, newest first: D, C, B, A. Full runs: D cancelled, C success then a later
# failure, B success, A success.
echo "[{\"sha\":\"$D\"},{\"sha\":\"$C\"},{\"sha\":\"$B\"},{\"sha\":\"$A\"}]" >"$tmp/fx/commits"
echo "{\"workflow_runs\":[
  {\"head_sha\":\"$D\",\"event\":\"push\",\"conclusion\":\"cancelled\",\"created_at\":\"2026-11-24T14:00:00Z\",\"id\":4},
  {\"head_sha\":\"$C\",\"event\":\"push\",\"conclusion\":\"success\",\"created_at\":\"2026-11-24T12:00:00Z\",\"id\":3},
  {\"head_sha\":\"$C\",\"event\":\"schedule\",\"conclusion\":\"failure\",\"created_at\":\"2026-11-24T13:00:00Z\",\"id\":5},
  {\"head_sha\":\"$B\",\"event\":\"push\",\"conclusion\":\"success\",\"created_at\":\"2026-11-24T11:00:00Z\",\"id\":2},
  {\"head_sha\":\"$A\",\"event\":\"merge_group\",\"conclusion\":\"success\",\"created_at\":\"2026-11-24T10:00:00Z\",\"id\":1},
  {\"head_sha\":\"$A\",\"event\":\"push\",\"conclusion\":\"success\",\"created_at\":\"2026-11-24T10:00:00Z\",\"id\":0}]}" >"$tmp/fx/fullruns"
printf '%s\n%s\n' "$B" "$A" >"$tmp/fx/ship"
: >"$GH_LOG"
out=$("$SCRIPT" pick 0.141.0)
check 'the newest commit with a green full run that the gate ships' "P $B" "$out"
check 'a commit whose newest full run failed never reaches the gate' no "$(grep -qF "gate facts 0.142.0 $C" "$GH_LOG" && echo yes || echo no)"
check 'a cancelled full run never reaches the gate' no "$(grep -qF "gate facts 0.142.0 $D" "$GH_LOG" && echo yes || echo no)"
check 'the window starts 48 h back' yes "$(grep -qF 'since=2026-11-22T15:00:00Z' "$GH_LOG" && echo yes || echo no)"
check 'the full runs are read from main, completed, in the window' yes \
  "$(grep -qF 'browser-test.yml/runs?branch=main&status=completed&created=%3E%3D2026-11-22T15:00:00Z' "$GH_LOG" && echo yes || echo no)"
printf '%s\n' "$A" >"$tmp/fx/ship"
out=$("$SCRIPT" pick 0.141.0)
check 'the gate refuses the newest: the next one' "P $A" "$out"
: >"$tmp/fx/ship"
out=$("$SCRIPT" pick 0.141.0)
check 'the gate ships none: no release, with the newest reason' \
  "NONE none of the newest 2 main commits with a green full run passed the gate (newest, ${B:0:12}: required check typecheck has no merge-queue run on P ${B:0:12})" "$out"
printf '%s\n' "$A" >"$tmp/fx/ship"
out=$(MAX_CANDIDATES=1 "$SCRIPT" pick 0.141.0)
check 'at most MAX_CANDIDATES go to the gate' "NONE none of the newest 1 main commits with a green full run passed the gate (newest, ${B:0:12}: required check typecheck has no merge-queue run on P ${B:0:12})" "$out"
printf '%s\n' "$B" >"$tmp/fx/ship"
out=$(GATE_UNREADABLE=$B "$SCRIPT" pick 0.141.0)
check 'a gate that cannot read its facts is a refusal' "NONE none of the newest 2 main commits with a green full run passed the gate (newest, ${B:0:12}: the gate could not read its facts)" "$out"
out=$(FULL_RUN_WORKFLOWS='browser-test.yml browser-test.yml' "$SCRIPT" pick 0.141.0)
check 'every full-run workflow must be green' "P $B" "$out"
# The gate reads the range since the newest tag below the version it is given,
# so pick asks with a version the cut makes, never the previous release's.
: >"$GH_LOG"
out=$("$SCRIPT" pick 0.141.0)
check 'pick asks the gate with the next minor, the version a cut that adds something makes' \
  "P $B yes no" "$out $(grep -qF "gate facts 0.142.0 $B" "$GH_LOG" && echo yes || echo no) $(grep -qF 'gate facts 0.141.0 ' "$GH_LOG" && echo yes || echo no)"
: >"$GH_LOG"
out=$(GATE_SHIP_VERSION=0.142.0 "$SCRIPT" pick 0.141.0)
check 'a RELEASE-OK for the next minor cuts, asked once' "P $B 1" "$out $(grep -c "gate facts .* $B" "$GH_LOG" | tr -d ' ')"
: >"$GH_LOG"
out=$(GATE_SHIP_VERSION=0.141.1 "$SCRIPT" pick 0.141.0)
check 'a RELEASE-OK for the next patch cuts, asked again at the patch' "P $B yes" "$out $(grep -qF "gate facts 0.141.1 $B" "$GH_LOG" && echo yes || echo no)"
out=$(GATE_SHIP_VERSION=0.141.0 "$SCRIPT" pick 0.141.0)
check 'a RELEASE-OK for the previous version does not cut, and the refusal names the next minor' \
  "NONE none of the newest 2 main commits with a green full run passed the gate (newest, ${B:0:12}: Security has not reviewed #9 at the merged head; a Security RELEASE-OK for v0.142.0 at P ${B:0:12} overrides)" "$out"
: >"$tmp/fx/ship"
: >"$GH_LOG"
out=$("$SCRIPT" pick 0.141.0)
check 'a refusal no RELEASE-OK could lift is not asked again at the patch' no "$(grep -qF 'gate facts 0.141.1 ' "$GH_LOG" && echo yes || echo no)"
printf '%s\n' "$B" >"$tmp/fx/ship"
: >"$GH_LOG"
out=$(IN_VERSION=0.150.0 GATE_SHIP_VERSION=0.150.0 "$SCRIPT" pick 0.141.0)
check "a dispatch's version is the one the gate is asked with" "P $B no" "$out $(grep -qF 'gate facts 0.142.0 ' "$GH_LOG" && echo yes || echo no)"
out=$(GATE_SHIP_VERSION=0.142.0 "$SCRIPT" pin 0.141.0 "$B")
check 'pin keeps the version it is given (a rollback or a resume names its own)' \
  "NONE the gate refuses ${B:0:12}: Security has not reviewed #9 at the merged head; a Security RELEASE-OK for v0.141.0 at P ${B:0:12} overrides" "$out"
# The cut comes before QA can check P (DOR-5689); Security's part still holds.
: >"$tmp/fx/ship"
printf '%s\n' "$B" >"$tmp/fx/signoffs"
out=$("$SCRIPT" pick 0.141.0)
check 'a gate missing only the QA GO still cuts' "P $B" "$out"
out=$(SIGNOFF_REFUSAL='no Security RELEASE-OK' "$SCRIPT" pick 0.141.0)
check 'a gate missing a Security proof does not cut' \
  "NONE none of the newest 2 main commits with a green full run passed the gate (newest, ${B:0:12}: no Security RELEASE-OK for v0.141.0 at P $B; QA must post it for this exact version and full P on a release-ok issue, with its provenance line)" "$out"
out=$(SIGNOFF_REFUSAL='the QA GO is missing; no QA GO' "$SCRIPT" pick 0.141.0)
check 'another refusal that names the QA GO later does not cut' \
  "NONE none of the newest 2 main commits with a green full run passed the gate (newest, ${B:0:12}: the QA GO is missing; no QA GO for v0.141.0 at P $B; QA must post it for this exact version and full P on a release-ok issue, with its provenance line)" "$out"
out=$("$SCRIPT" pin 0.142.1 "$B")
check 'pin: a gate missing only the QA GO still cuts' "P $B" "$out"
rm "$tmp/fx/signoffs"
# A merge with no PM GO (release-gate.sh rule 6, DOR-5741): the cut steps below
# it. Main D, C, B, A, every full run green; #77 merged as C, so D and C hold it.
cp "$tmp/fx/fullruns" "$tmp/fx/fullruns.kept"
echo "{\"workflow_runs\":[
  {\"head_sha\":\"$D\",\"event\":\"push\",\"conclusion\":\"success\",\"created_at\":\"2026-11-24T14:00:00Z\",\"id\":4},
  {\"head_sha\":\"$C\",\"event\":\"push\",\"conclusion\":\"success\",\"created_at\":\"2026-11-24T12:00:00Z\",\"id\":3},
  {\"head_sha\":\"$B\",\"event\":\"push\",\"conclusion\":\"success\",\"created_at\":\"2026-11-24T11:00:00Z\",\"id\":2},
  {\"head_sha\":\"$A\",\"event\":\"push\",\"conclusion\":\"success\",\"created_at\":\"2026-11-24T10:00:00Z\",\"id\":0}]}" >"$tmp/fx/fullruns"
printf '%s\n' "$D" "$C" >"$tmp/fx/pmgo"
echo "$C" >"$tmp/fx/pmgo-squash"
printf '%s\n' "$C" "$B" "$A" >"$tmp/fx/ship"
echo '{"status":"identical"}' >"$tmp/fx/comparebr_$C...$C"
echo '{"status":"behind"}' >"$tmp/fx/comparebr_$C...$B"
echo '{"status":"behind"}' >"$tmp/fx/comparebr_$C...$A"
: >"$GH_LOG"
out=$("$SCRIPT" pick 0.141.0)
check 'no PM GO on a merge: the cut takes the newest P below it' "P $B" "$out"
check '... the commits that hold it are passed over, never asked' "no yes" \
  "$(grep -qF "gate facts 0.142.0 $C" "$GH_LOG" && echo yes || echo no) $(grep -qF "compare/$C...$C?per_page=1" "$GH_LOG" && echo yes || echo no)"
out=$(MAX_CANDIDATES=2 "$SCRIPT" pick 0.141.0)
check '... and do not count against MAX_CANDIDATES' "P $B" "$out"
out=$(MAX_CANDIDATES=1 "$SCRIPT" pick 0.141.0)
check '... nor does the ask that found the merge' "P $B" "$out"
# A named commit (the dispatch's p, a rollback, a resume) is never stepped below.
pmwhy="no PM GO for #77 at its merged head 1212121212121212121212121212121212121212 (PM text: privacy-telemetry), merged as $C; the PM posts \`dorkos-pm-go v1 repo=made-up/repo pr=77 head=1212121212121212121212121212121212121212\` on #77 with its provenance line, or the cut takes a P before ${C:0:12}"
out=$("$SCRIPT" pin 0.142.0 "$D")
check 'pin: a P that holds the merge refuses with the reason, and never steps back' "NONE the gate refuses ${D:0:12}: $pmwhy" "$out"
# v0.141.0 back-merged at C, after #77: below it main still reads 0.140.0.
printf '{"content":"%s"}' "$(b64 $'0.140.0\n')" >"$tmp/fx/version_$B"
: >"$GH_LOG"
out=$("$SCRIPT" pick 0.141.0)
check 'nothing below it was back-merged: no cut, the PR named, the older commit never asked' \
  "NONE no commit can be cut below merge ${C:0:12}, which has no PM GO: main reads 0.140.0 at ${B:0:12}, before v0.141.0 was back-merged, so the release waits for the PM's GO (newest, ${D:0:12}: $pmwhy) 1" \
  "$out $(grep -c '^gate facts' "$GH_LOG" | tr -d ' ')"
printf '{"content":"%s"}' "$(b64 $'0.141.0\n')" >"$tmp/fx/version_$B"
out=$("$SCRIPT" pick 0.141.0)
check '... and back-merged there, it is cut' "P $B" "$out"
rm "$tmp/fx/version_$B"
rm "$tmp/fx/comparebr_$C...$C"
echo '{"status":"behind"}' >"$tmp/fx/comparebr"
: >"$GH_LOG"
out=$("$SCRIPT" pick 0.141.0)
check 'a compare that cannot tell: the gate is asked, and decides' "P $B yes" "$out $(grep -qF "gate facts 0.142.0 $C" "$GH_LOG" && echo yes || echo no)"
rm "$tmp/fx/comparebr"
echo '{"status":"identical"}' >"$tmp/fx/comparebr_$C...$C"
printf '%s\n' "$D" >"$tmp/fx/pmgo"
echo "$D" >"$tmp/fx/pmgo-squash"
echo '{"status":"behind"}' >"$tmp/fx/comparebr_$D...$C"
out=$("$SCRIPT" pick 0.141.0)
check 'the PR is the newest commit: the cut takes the one below it' "P $C" "$out"
printf '%s\n' "$D" "$C" "$B" "$A" >"$tmp/fx/pmgo"
echo "$A" >"$tmp/fx/pmgo-squash"
for x in "$D" "$C" "$B"; do echo '{"status":"ahead"}' >"$tmp/fx/comparebr_$A...$x"; done
echo '{"status":"identical"}' >"$tmp/fx/comparebr_$A...$A"
: >"$GH_LOG"
out=$("$SCRIPT" pick 0.141.0)
check 'every candidate holds it: no cut, naming the PR, after one gate read' \
  "NONE none of the newest 1 main commits with a green full run passed the gate (newest, ${D:0:12}: no PM GO for #77 at its merged head 1212121212121212121212121212121212121212 (PM text: privacy-telemetry), merged as $A; the PM posts \`dorkos-pm-go v1 repo=made-up/repo pr=77 head=1212121212121212121212121212121212121212\` on #77 with its provenance line, or the cut takes a P before ${A:0:12}) 1" \
  "$out $(grep -c '^gate facts' "$GH_LOG" | tr -d ' ')"
check 'the step-back makes no write call' no "$(grep -qE -- '--method|-X ' "$GH_LOG" && echo yes || echo no)"
rm -f "$tmp/fx/pmgo" "$tmp/fx/pmgo-squash" "$tmp/fx"/comparebr_*
mv "$tmp/fx/fullruns.kept" "$tmp/fx/fullruns"
printf '%s\n' "$B" >"$tmp/fx/ship"
echo '{"workflow_runs":[]}' >"$tmp/fx/fullruns"
out=$("$SCRIPT" pick 0.141.0)
check 'no green full run in the window' 'NONE no main commit of the last 48 h has a green full run' "$out"
rm "$tmp/fx/fullruns"
out=$("$SCRIPT" pick 0.141.0)
check 'an unreadable run list is no pick' "NONE could not read main's commits or full runs" "$out"
out=$(GATE="$tmp/no-such-gate" "$SCRIPT" pick 0.141.0)
check 'no gate script: no pick' 'NONE scripts/release-gate.sh is not on main yet (#4209), so no commit can be proved' "$out"
check 'pick makes no write call' no "$(grep -qE -- '--method|-X ' "$GH_LOG" && echo yes || echo no)"

# pin: the gate on one named commit (a rollback's P_prev), with no window.
printf '%s\n' "$C" >"$tmp/fx/ship"
: >"$GH_LOG"
out=$("$SCRIPT" pin 0.142.1 "$C")
check 'pin: the gate ships P_prev' "P $C" "$out"
check 'pin asks the gate about that commit with the rollback version' yes "$(grep -qF "gate facts 0.142.1 $C" "$GH_LOG" && echo yes || echo no)"
check 'pin reads no commit window and no full-run list' no "$(grep -qE 'commits\?sha=main|browser-test.yml/runs' "$GH_LOG" && echo yes || echo no)"
out=$("$SCRIPT" pin 0.142.1 "$D")
check 'pin: the gate refuses P_prev, with its reason' "NONE the gate refuses ${D:0:12}: required check typecheck has no merge-queue run on P ${D:0:12}" "$out"
out=$(GATE_UNREADABLE=$C "$SCRIPT" pin 0.142.1 "$C")
check 'pin: a gate that cannot read is a refusal' "NONE the gate refuses ${C:0:12}: the gate could not read its facts" "$out"
"$SCRIPT" pin 0.142.1 abc >/dev/null 2>&1
check 'pin needs a full sha' 2 "$?"

# --- commits, on a throwaway repo ---
g() { git -C "$tmp/repo" -c user.name=t -c user.email=t@t -c commit.gpgsign=false -c tag.gpgsign=false "$@"; }
mkdir -p "$tmp/repo" && git -C "$tmp/repo" init -q
echo 1 >"$tmp/repo/VERSION" && g add . && g commit -qm 'chore(release): v0.141.0' && g tag v0.141.0
mkdir -p "$tmp/repo/changelog/unreleased"
echo a >"$tmp/repo/changelog/unreleased/x.md" && echo b >"$tmp/repo/new file.ts" && g add . && g commit -qm 'feat(x): adds x (#1)'
echo 2 >"$tmp/repo/VERSION" && g add . && g commit -qm 'fix(y): no new file (#2)'
p=$(g rev-parse HEAD)
x=$(g rev-parse HEAD^)
out=$("$SCRIPT" commits "$tmp/repo" 0.141.0 "$p")
expected=$(printf '%s fix(y): no new file (#2)\n%s feat(x): adds x (#1)\tchangelog/unreleased/x.md\tnew file.ts' "$p" "$x")
check 'commits lists v<previous>..P, newest first, with added paths' "$expected" "$out"
"$SCRIPT" commits "$tmp/repo" 0.140.0 "$p" >/dev/null 2>&1
check 'no tag for previous: exit 2' 2 "$?"

# The release of PREVIOUS, back-merged and published with its .dmg after the
# back-merge landed: its Homebrew dispatch is owed, even on a cut day.
fx_base
echo '[{"tag_name":"v0.141.0","draft":false,"published_at":"2026-11-24T14:00:00Z","assets":[{"name":"DorkOS-0.141.0-arm64.dmg"}]}]' >"$tmp/fx/releases"
facts
check 'the latest release owes Homebrew: Homebrew before the cut' 'HOMEBREW 0.141.0' "$("$SCRIPT" decide "$tmp/facts.json")"
echo '{"workflow_runs":[{"id":1}]}' >"$tmp/fx/homebrewruns"
facts
check 'a Homebrew run since its publish: the cut goes ahead' CUT "$("$SCRIPT" decide "$tmp/facts.json")"
echo '[{"tag_name":"v0.141.0","draft":false,"published_at":"2026-11-24T14:00:00Z","assets":[]}]' >"$tmp/fx/releases"
echo '{"workflow_runs":[]}' >"$tmp/fx/homebrewruns"
facts
check 'no .dmg on the latest release: no Homebrew read, the cut goes ahead' 'CUT no' \
  "$("$SCRIPT" decide "$tmp/facts.json") $(grep -qF update-homebrew "$GH_LOG" && echo yes || echo no)"
fx_base

# --- the steps after npm, through the stubbed gh (DOR-5574) ---
# GH_TOKEN is the workflow token (wf-token), APP_TOKEN the merge-tail app's
# (app-token); the stub logs which one each call carries.
export APP_TOKEN=app-token
step() {
  : >"$GH_LOG"
  : >"$GH_LOG.input"
  GH_TOKEN=wf-token "$SCRIPT" "$@" >"$tmp/step.out" 2>"$tmp/step.err"
  rc=$?
}
# The call log with --jq filters dropped and temp files named <f>.
calls() { sed -e 's/ --jq .*$//' -e 's#--input /[^ ]*#--input <f>#' -e 's#--body-file /[^ ]*#--body-file <f>#' -e 's#--repo /[^ ]*#--repo <dir>#' "$GH_LOG"; }
writes() { calls | grep -E -- '--method |\] (workflow run|pr create|pr merge)'; }
has() { grep -qF -- "$2" <<<"$1" && echo yes || echo no; }
fx_steps() {
  fx_base
  echo "{\"object\":{\"sha\":\"$B\"}}" >"$tmp/fx/tip"
  echo "{\"object\":{\"type\":\"commit\",\"sha\":\"$B\"}}" >"$tmp/fx/tagref"
  echo '[]' >"$tmp/fx/releases"
  echo '[]' >"$tmp/fx/openissues"
  echo '{"id":5,"tag_name":"v0.142.0","draft":true}' >"$tmp/fx/release_post"
  echo '{"id":5,"tag_name":"v0.142.0","draft":true}' >"$tmp/fx/release_patch"
  echo '{"html_url":"https://github.com/made-up/repo/issues/88"}' >"$tmp/fx/issue_post"
  printf '%s\n' '# Changelog' '' '## [0.142.0] - 2026-11-24' '' '### Added' '' '- Rooms remember your layout (`@dork-labs/cli` too)' '' \
    '## [0.141.0] - 2026-11-23' '' '- Older' >"$tmp/fx/changelog"
}
R_REF="[wf] api repos/made-up/repo/git/ref/heads/release/v0.142.0
[wf] api repos/made-up/repo/git/ref/tags/v0.142.0"
RUNS="[wf] api repos/made-up/repo/actions/workflows/desktop-release.yml/runs?event=workflow_dispatch&branch=main&per_page=50
[wf] api repos/made-up/repo/actions/workflows/publish-docker.yml/runs?event=workflow_dispatch&branch=main&per_page=50"
ISSUE="[wf] api repos/made-up/repo/issues?state=open&per_page=100
[wf] api --method POST repos/made-up/repo/issues --input -"

# SURFACES: no release, no surface run.
fx_steps
step surfaces 0.142.0
check 'surfaces: exit 0' 0 "$rc"
check 'surfaces: every call, in order, with its token' "$R_REF
$RUNS
[app] api repos/made-up/repo/releases?per_page=100
[wf] api -H Accept: application/vnd.github.raw+json repos/made-up/repo/contents/CHANGELOG.md?ref=$B
[app] api --method POST repos/made-up/repo/releases --input <f>" "$(calls)"
check 'surfaces: dispatches nothing, prints both workflows to dispatch' $'desktop-release.yml\npublish-docker.yml' "$(cat "$tmp/step.out")"
check 'surfaces: a draft for the tag, its body the section by file' true \
  "$(jq -s '.[0] | .draft == true and .tag_name == "v0.142.0" and .name == "v0.142.0"
    and (.body | startswith("### Added\n\n- Rooms remember your layout")) and (.body | contains("## [") | not)
    and (.body | contains("https://github.com/made-up/repo/compare/v0.141.0...v0.142.0"))' "$GH_LOG.input")"
check 'surfaces: the notes never go through -f' no "$(has "$(cat "$GH_LOG")" ' -f body')"
# An annotated tag is peeled once.
echo "{\"object\":{\"type\":\"tag\",\"sha\":\"$D\"}}" >"$tmp/fx/tagref"
echo "{\"object\":{\"type\":\"commit\",\"sha\":\"$B\"}}" >"$tmp/fx/tagobj"
step surfaces 0.142.0
check 'surfaces: an annotated tag is peeled to its commit' "0 yes" "$rc $(has "$(calls)" "[wf] api repos/made-up/repo/git/tags/$D")"

# Condition 8: an existing draft gets exactly the computed notes.
fx_steps
echo '[{"id":5,"tag_name":"v0.142.0","draft":true},{"id":4,"tag_name":"v0.141.0","draft":false}]' >"$tmp/fx/releases"
step surfaces 0.142.0
check 'surfaces: an existing draft is patched, not duplicated' "0 yes no" \
  "$rc $(has "$(calls)" '[app] api --method PATCH repos/made-up/repo/releases/5 --input <f>') $(has "$(calls)" '--method POST repos/made-up/repo/releases')"
check 'surfaces: the patch sets the computed body' true "$(jq -s '.[0] | (.body | startswith("### Added")) and (has("draft") | not)' "$GH_LOG.input")"
# GitHub's answer to the draft write must be the tag, still a draft; anything
# else stops the step before any dispatch.
for answer in '{"id":5,"tag_name":"v0.142.0","draft":false}' '{"id":5,"tag_name":"v0.141.0","draft":true}' '{}'; do
  fx_steps
  echo "$answer" >"$tmp/fx/release_post"
  step surfaces 0.142.0
  check "surfaces: the draft POST answers $answer: fail, no call after it" \
    "2 [app] api --method POST repos/made-up/repo/releases --input <f>" "$rc $(calls | tail -n 1)"
  fx_steps
  echo '[{"id":5,"tag_name":"v0.142.0","draft":true}]' >"$tmp/fx/releases"
  echo "$answer" >"$tmp/fx/release_patch"
  step surfaces 0.142.0
  check "surfaces: the draft PATCH answers $answer: fail, no call after it" \
    "2 [app] api --method PATCH repos/made-up/repo/releases/5 --input <f>" "$rc $(calls | tail -n 1)"
done

# Refusals: nothing written but the one issue.
refused() { # <name> <expected calls before the issue>
  check "$1: exit 1" 1 "$rc"
  check "$1: writes nothing but the issue" '[wf] api --method POST repos/made-up/repo/issues --input -' "$(writes)"
  check "$1: the calls" "$2
$ISSUE" "$(calls)"
}
fx_steps
echo '[{"id":5,"tag_name":"v0.142.0","draft":false}]' >"$tmp/fx/releases"
step surfaces 0.142.0
refused 'surfaces: a published release no desktop run made' "$R_REF
$RUNS
[app] api repos/made-up/repo/releases?per_page=100"
check 'surfaces: the issue is titled for the surfaces' 'Release surfaces v0.142.0 need a hand' "$(jq -rs '.[0].title' "$GH_LOG.input")"
fx_steps
echo '[{"id":5,"tag_name":"v0.142.0","draft":true},{"id":6,"tag_name":"v0.142.0","draft":true}]' >"$tmp/fx/releases"
step surfaces 0.142.0
refused 'surfaces: two releases for the tag' "$R_REF
$RUNS
[app] api repos/made-up/repo/releases?per_page=100"
fx_steps
echo "{\"object\":{\"type\":\"commit\",\"sha\":\"$C\"}}" >"$tmp/fx/tagref"
step surfaces 0.142.0
refused 'surfaces: the tag is not the branch tip' "$R_REF"
contains 'surfaces: the issue says the tag is not the tip' "tag v0.142.0 is at ${C:0:12}, not at the tip of release/v0.142.0 (${B:0:12})" "$(cat "$GH_LOG.input")"
fx_steps
printf '%s\n' '## [0.142.0] - 2026-11-24' '' '- Thanks @stranger for the report' '' '## [0.141.0]' >"$tmp/fx/changelog"
step surfaces 0.142.0
refused 'surfaces: a bare @mention in the notes: no draft' "$R_REF
$RUNS
[app] api repos/made-up/repo/releases?per_page=100
[wf] api -H Accept: application/vnd.github.raw+json repos/made-up/repo/contents/CHANGELOG.md?ref=$B"
contains 'surfaces: the issue carries the checker output' '`@stranger` would ping' "$(jq -rs '.[0].body' "$GH_LOG.input" | tr "'" '`')"
fx_steps
printf '%s\n' '## [0.141.0] - 2026-11-23' '' '- Older' >"$tmp/fx/changelog"
step surfaces 0.142.0
check 'surfaces: no section for the version: refuse' '1 [wf] api --method POST repos/made-up/repo/issues --input -' "$rc $(writes)"
fx_steps
echo '[{"number":88,"title":"Release surfaces v0.142.0 need a hand"},{"number":89,"title":"Release surfaces v0.142.0 need a hand","pull_request":{}}]' >"$tmp/fx/openissues"
echo "{\"object\":{\"type\":\"commit\",\"sha\":\"$C\"}}" >"$tmp/fx/tagref"
step surfaces 0.142.0
check 'surfaces: the issue already open: nothing written, still refused' '1 ' "$rc $(writes)"

# Only the surface with no run for the tag is named.
fx_steps
echo '{"workflow_runs":[{"display_title":"Desktop Release v0.142.0","status":"in_progress","created_at":"2026-11-24T16:00:00Z","id":4}]}' >"$tmp/fx/desktopruns"
step surfaces 0.142.0
check 'surfaces: desktop running: Docker only, no release read' "$R_REF
$RUNS publish-docker.yml" "$(calls) $(cat "$tmp/step.out")"
echo '{"workflow_runs":[{"display_title":"Publish Docker Image v0.142.0","status":"completed","conclusion":"success","created_at":"2026-11-24T16:00:00Z","id":4}]}' >"$tmp/fx/dockerruns"
step surfaces 0.142.0
check 'surfaces: both have runs: nothing written, nothing to dispatch' "0 " "$rc $(writes)$(cat "$tmp/step.out")"
fx_steps
APP_TOKEN='' step surfaces 0.142.0
check 'surfaces: no app token: usage error, no call' '2 ' "$rc $(cat "$GH_LOG")"

# HOMEBREW: published with its .dmg, then update-homebrew.yml named for the
# workflow's dispatch step; the script itself dispatches nothing.
fx_steps
echo '{"draft":false,"assets":[{"name":"DorkOS-0.142.0-arm64.dmg"}]}' >"$tmp/fx/releasetag"
step homebrew 0.142.0
check 'homebrew: reads the release, prints update-homebrew.yml' "0 [wf] api repos/made-up/repo/releases/tags/v0.142.0 update-homebrew.yml" "$rc $(calls) $(cat "$tmp/step.out")"
echo '{"draft":false,"assets":[{"name":"latest-mac.yml"}]}' >"$tmp/fx/releasetag"
step homebrew 0.142.0
check 'homebrew: no .dmg yet: nothing to dispatch' '2 ' "$rc $(writes)$(cat "$tmp/step.out")"

# BACKMERGE, with a stub for main's backmerge.ts. R = $B (tag and branch tip),
# its one parent $A, main's tip $C; the back-merge commit $D.
cat >"$tmp/node" <<'EOF'
#!/usr/bin/env bash
tok=other
[ "${GH_TOKEN:-}" = app-token ] && tok=app
printf '[%s] node %s (GITHUB_REPOSITORY=%s)\n' "$tok" "$*" "${GITHUB_REPOSITORY:-}" >>"$GH_LOG"
case "${NODE_ANSWER:-commit}" in
  commit) echo "COMMIT $NODE_SHA" ;;
  reuse) echo "REUSE $NODE_SHA" ;;
  refuse) echo 'The back-merge of v0.142.0 holds more than the release commit'"'"'s metadata:' >&2
    echo '  x/y.ts is not a file the release commit changed' >&2; exit 1 ;;
  junk) echo 'hello' ;;
esac
EOF
chmod +x "$tmp/node"
export NODE="$tmp/node" NODE_SHA=$D
fx_bm() {
  fx_steps
  echo "{\"parents\":[{\"sha\":\"$A\"}],\"message\":\"chore(release): v0.142.0\"}" >"$tmp/fx/rcommit"
  echo "{\"ahead_by\":1,\"merge_base_commit\":{\"sha\":\"$A\"}}" >"$tmp/fx/comparebr"
}
BM_READS="$R_REF
[wf] api repos/made-up/repo/git/commits/$B
[wf] api repos/made-up/repo/compare/$C...$B"
BM_NODE="[app] node $repo_root/scripts/release/backmerge.ts --version 0.142.0 --repo <dir> --base $C --release $B (GITHUB_REPOSITORY=made-up/repo)"
fx_bm
step backmerge 0.142.0 "$tmp/repo" "$C"
check 'backmerge: exit 0' 0 "$rc"
check 'backmerge: every call, in order, with its token' "$BM_READS
$BM_NODE
[app] pr create --repo made-up/repo --base main --head release-backmerge/v0.142.0 --title chore(release): back-merge v0.142.0 --body-file <f> --label skip-changelog
[app] pr merge https://github.com/made-up/repo/pull/77 --repo made-up/repo --auto --match-head-commit $D" "$(calls)"
NODE_ANSWER=reuse step backmerge 0.142.0 "$tmp/repo" "$C"
check 'backmerge: a reused branch gets its PR, armed at its commit' "0 yes" \
  "$rc $(has "$(calls)" "--auto --match-head-commit $D")"

bm_refused() { # <name> <calls before the issue>
  check "$1: exit 1" 1 "$rc"
  check "$1: writes nothing but the issue" '[wf] api --method POST repos/made-up/repo/issues --input -' "$(writes)"
  check "$1: the calls" "$2
$ISSUE" "$(calls)"
  check "$1: the back-merge issue" 'Release back-merge v0.142.0 needs a hand' "$(jq -rs '.[0].title' "$GH_LOG.input")"
}
fx_bm
echo "{\"object\":{\"type\":\"commit\",\"sha\":\"$C\"}}" >"$tmp/fx/tagref"
step backmerge 0.142.0 "$tmp/repo" "$C"
bm_refused 'backmerge: the branch tip is not the tag' "$R_REF"
fx_bm
echo "{\"object\":{\"sha\":\"$D\"}}" >"$tmp/fx/tip"
step backmerge 0.142.0 "$tmp/repo" "$C"
bm_refused 'backmerge: the branch moved past the tag' "$R_REF"
fx_bm
echo "{\"ahead_by\":2,\"merge_base_commit\":{\"sha\":\"$A\"}}" >"$tmp/fx/comparebr"
step backmerge 0.142.0 "$tmp/repo" "$C"
bm_refused 'backmerge: R two commits ahead of main' "$BM_READS"
fx_bm
echo "{\"ahead_by\":1,\"merge_base_commit\":{\"sha\":\"$C\"}}" >"$tmp/fx/comparebr"
step backmerge 0.142.0 "$tmp/repo" "$C"
bm_refused 'backmerge: R'"'"'s parent is not the merge base' "$BM_READS"
fx_bm
echo "{\"parents\":[{\"sha\":\"$A\"},{\"sha\":\"$C\"}],\"message\":\"chore(release): v0.142.0\"}" >"$tmp/fx/rcommit"
step backmerge 0.142.0 "$tmp/repo" "$C"
bm_refused 'backmerge: R is a merge' "$BM_READS"
fx_bm
NODE_ANSWER=refuse step backmerge 0.142.0 "$tmp/repo" "$C"
bm_refused 'backmerge: backmerge.ts refuses (R not a release commit, a stray path, a conflict)' "$BM_READS
$BM_NODE"
contains 'backmerge: the issue carries the refusal, fenced' $'```text\nThe back-merge of v0.142.0 holds more' "$(jq -rs '.[0].body' "$GH_LOG.input")"
NODE_ANSWER=junk step backmerge 0.142.0 "$tmp/repo" "$C"
bm_refused 'backmerge: no commit printed' "$BM_READS
$BM_NODE"
fx_bm
GH_FAIL='pr create' step backmerge 0.142.0 "$tmp/repo" "$C"
check 'backmerge: the PR could not be opened: one issue' "1 yes no" \
  "$rc $(has "$(writes)" '--method POST repos/made-up/repo/issues') $(has "$(writes)" 'pr merge')"
GH_FAIL='pr merge' step backmerge 0.142.0 "$tmp/repo" "$C"
check 'backmerge: auto-merge could not be armed: one issue' "1 yes" "$rc $(has "$(writes)" '--method POST repos/made-up/repo/issues')"
APP_TOKEN='' step backmerge 0.142.0 "$tmp/repo" "$C"
check 'backmerge: no app token: usage error, no call' '2 ' "$rc $(cat "$GH_LOG")"
step backmerge 0.142.0 "$tmp/repo" abc
check 'backmerge: B must be a full sha' 2 "$rc"
step backmerge 0.142.0 "$tmp/no-such-dir" "$C"
check 'backmerge: the checkout must exist' 2 "$rc"

# Picks of main ABOVE the release commit (v0.159.0: release/* PRs merge
# rebase-only, so a pick after the cut lands on top and the tag goes on it).
# The tag and tip at E, a pick of S1 on the release commit $B.
E=eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee
G=abababababababababababababababababababab
S1=1111111111111111111111111111111111111111
S2=2222222222222222222222222222222222222222
pickc() { jq -cn --arg p "$2" --arg m "$3" '{parents: ($p | split(" ") | map({sha: .})), message: $m}' >"$tmp/fx/rcommit_$1"; }
fx_above() {
  fx_bm
  echo "{\"object\":{\"sha\":\"$E\"}}" >"$tmp/fx/tip"
  echo "{\"object\":{\"type\":\"commit\",\"sha\":\"$E\"}}" >"$tmp/fx/tagref"
  pickc "$E" "$B" "fix(release-qa): a thing (#5994)

(cherry picked from commit $S1)"
  echo '{"status":"ahead"}' >"$tmp/fx/comparebr_$S1...$C"
}
ABOVE_READS="$R_REF
[wf] api repos/made-up/repo/git/commits/$E
[wf] api repos/made-up/repo/compare/$S1...$C?per_page=1"
fx_above
step backmerge 0.142.0 "$tmp/repo" "$C"
check 'backmerge, a pick above: exit 0' 0 "$rc"
check 'backmerge, a pick above: steps down to the release commit and picks only it' "$ABOVE_READS
[wf] api repos/made-up/repo/git/commits/$B
[wf] api repos/made-up/repo/compare/$C...$B
$BM_NODE
[app] pr create --repo made-up/repo --base main --head release-backmerge/v0.142.0 --title chore(release): back-merge v0.142.0 --body-file <f> --label skip-changelog
[app] pr merge https://github.com/made-up/repo/pull/77 --repo made-up/repo --auto --match-head-commit $D" "$(calls)"
contains 'backmerge, a pick above: the PR body names the release commit' "the release commit $B (VERSION" "$(cat "$GH_LOG.body")"
contains 'backmerge, a pick above: the PR body names the tag and the pick' \
  "Tag v0.142.0 is at $E, 1 cherry-pick(s) of main above the release commit ($S1); they are on main already" "$(cat "$GH_LOG.body")"
fx_bm
step backmerge 0.142.0 "$tmp/repo" "$C"
check 'backmerge, no pick above: the PR body says nothing of picks' no "$(has "$(cat "$GH_LOG.body")" 'cherry-pick')"
fx_above
echo "{\"object\":{\"sha\":\"$G\"}}" >"$tmp/fx/tip"
echo "{\"object\":{\"type\":\"commit\",\"sha\":\"$G\"}}" >"$tmp/fx/tagref"
pickc "$G" "$E" "fix: another (#2)
(cherry picked from commit $S2)"
echo '{"status":"identical"}' >"$tmp/fx/comparebr_$S2...$C"
step backmerge 0.142.0 "$tmp/repo" "$C"
check 'backmerge, two picks above: down to the release commit' "0 yes" "$rc $(has "$(calls)" "--release $B ")"
contains 'backmerge, two picks above: the body names both' "2 cherry-pick(s) of main above the release commit ($S2 $S1)" "$(cat "$GH_LOG.body")"
bm_issue() { jq -rs '.[0].body' "$GH_LOG.input"; }
fx_above
pickc "$E" "$B" "fix(release-qa): a thing (#5994)"
echo "{\"ahead_by\":2,\"merge_base_commit\":{\"sha\":\"$A\"}}" >"$tmp/fx/comparebr_$C...$E"
step backmerge 0.142.0 "$tmp/repo" "$C"
bm_refused 'backmerge, a commit above with no pick line' "$R_REF
[wf] api repos/made-up/repo/git/commits/$E
[wf] api repos/made-up/repo/compare/$C...$E"
contains 'backmerge, no pick line: it is the release commit, checked as before' "the release commit ${E:0:12} is not one commit on top of main (ahead by 2" "$(bm_issue)"
fx_above
echo '{"status":"diverged"}' >"$tmp/fx/comparebr_$S1...$C"
step backmerge 0.142.0 "$tmp/repo" "$C"
bm_refused 'backmerge, a pick above whose source is not on main' "$ABOVE_READS"
contains 'backmerge, source not on main: says so' "${E:0:12} above the release commit is a cherry-pick of ${S1:0:12}, which is not on main at ${C:0:12}" "$(bm_issue)"
fx_above
pickc "$E" "$B" "fix (#1)
(cherry picked from commit $S1)
(cherry picked from commit $S2)"
step backmerge 0.142.0 "$tmp/repo" "$C"
bm_refused 'backmerge, a pick above with two pick lines' "$R_REF
[wf] api repos/made-up/repo/git/commits/$E"
contains 'backmerge, two pick lines: says so' "${E:0:12} above the release commit is not a cherry-pick of one main commit with one parent" "$(bm_issue)"
fx_above
pickc "$E" "$B $A" "x
(cherry picked from commit $S1)"
step backmerge 0.142.0 "$tmp/repo" "$C"
bm_refused 'backmerge, a pick above with two parents' "$R_REF
[wf] api repos/made-up/repo/git/commits/$E"
fx_above
rm "$tmp/fx/comparebr_$S1...$C" "$tmp/fx/comparebr"
step backmerge 0.142.0 "$tmp/repo" "$C"
bm_refused 'backmerge, a pick above: unread source compare refuses' "$ABOVE_READS"
contains 'backmerge, unread source compare: says so' "whether ${S1:0:12}, picked as ${E:0:12}, is on main could not be read" "$(bm_issue)"
fx_above
rm "$tmp/fx/rcommit_$E" "$tmp/fx/rcommit"
step backmerge 0.142.0 "$tmp/repo" "$C"
bm_refused 'backmerge, a pick above: unread commit refuses' "$R_REF
[wf] api repos/made-up/repo/git/commits/$E"
contains 'backmerge, unread commit: says so' "the commit ${E:0:12} could not be read" "$(bm_issue)"
# Picks above and below: E on $B, and $B's one parent a pick (not on main), so
# the release commit is not one commit on top of main, as before.
fx_above
echo "{\"ahead_by\":2,\"merge_base_commit\":{\"sha\":\"$C\"}}" >"$tmp/fx/comparebr"
step backmerge 0.142.0 "$tmp/repo" "$C"
bm_refused 'backmerge, picks above and below: the picks below still refuse' "$ABOVE_READS
[wf] api repos/made-up/repo/git/commits/$B
[wf] api repos/made-up/repo/compare/$C...$B"
contains 'backmerge, picks above and below: names the release commit' "the release commit ${B:0:12} is not one commit on top of main (ahead by 2" "$(bm_issue)"
# 21 picks above: the tip, then 20 more down to E.
fx_above
prev=$E
for i in $(seq 1 20); do
  next=$(printf 'f%039d' "$i")
  pickc "$next" "$prev" "x
(cherry picked from commit $S1)"
  prev=$next
done
echo "{\"object\":{\"sha\":\"$prev\"}}" >"$tmp/fx/tip"
echo "{\"object\":{\"type\":\"commit\",\"sha\":\"$prev\"}}" >"$tmp/fx/tagref"
step backmerge 0.142.0 "$tmp/repo" "$C"
check 'backmerge, 21 picks above: refused' "1 yes" "$rc $(has "$(writes)" '--method POST repos/made-up/repo/issues')"
contains 'backmerge, 21 picks above: says so' 'more than 20 cherry-picks above the release commit' "$(bm_issue)"
step surfaces v0.142.0
check 'surfaces: the version must be X.Y.Z' 2 "$rc"
unset NODE NODE_SHA APP_TOKEN
fx_base

# --- the workflow: a dry run writes nothing ---
# Every job that can write (the app token, issues: write, actions: write) runs
# only when the plan says live, and the rollback's cut only after its hold.
wf=$repo_root/.github/workflows/daily-release.yml
job() { awk -v j="  $1:" '$0 == j {on = 1; print; next} on && /^  [A-Za-z0-9_-]+:$/ {exit} on' "$wf"; }
# Each job is there before any row that looks for what it lacks.
for j in plan hold cut advance; do
  check "the $j job is there" yes "$([ "$(job "$j" | wc -l)" -gt 8 ] && echo yes || echo no)"
done
check 'contains fails a block when only one of its lines matches' 1 \
  "$(fail=0; contains self $'a\nz' $'a\nb' 2>/dev/null; echo "$fail")"
for j in hold cut advance; do
  contains "$j runs only when live" "needs.plan.outputs.live == 'true'" "$(job "$j")"
done
contains 'hold runs for a rollback only' "needs.plan.outputs.step == 'rollback'" "$(job hold)"
contains 'hold writes issues and nothing else' $'    permissions:\n      issues: write\n    env:' "$(job hold)"
contains 'a rollback cuts only once its hold is set' "needs.plan.outputs.step == 'rollback' && needs.hold.result == 'success'" "$(job cut)"
contains 'the cut passes the rollback on' 'daily-release.sh cut "$VERSION" "$P" "$PREVIOUS" p ${ROLLBACK:+"$ROLLBACK"}' "$(job cut)"
check 'the plan job writes nothing' no "$(job plan | grep -E ': write$|create-github-app-token|--method' >/dev/null && echo yes || echo no)"
contains 'bad_version reaches the script through the env only' 'BAD_VERSION: ${{ inputs.bad_version }}' "$(job plan)"
check 'bad_version is read in that one env line and nowhere else' 1 "$(grep -c 'inputs\.bad_version' "$wf")"
contains 'a rollback checks bad_version (daily-release-inputs.sh) before facts' '          bash tools/scripts/daily-release.sh inputs'$'\n' "$(job plan)"
check 'the format check runs before facts' yes "$(job plan | awk '/daily-release.sh inputs$/ {v = NR} /daily-release.sh facts/ {f = NR} END {print (v && f && v < f) ? "yes" : "no"}')"
# Keep outputs one line: a line break in the decision or the pick would start
# another output key.
contains 'plan: the decision is one line before it is written' $'          decision=${decision//[$\'\\r\\n\']/ }\n          echo "Decision: $decision"' "$(job plan)"
check 'plan: one line before the decision output' yes \
  "$(job plan | awk '/decision=\$\{decision\/\// && !g {g = NR} /echo "decision=\$decision"/ && !w {w = NR} END {print (g && w && g < w) ? "yes" : "no"}')"
contains 'plan: the pick is one line before it is written' $'          pick=${pick//[$\'\\r\\n\']/ }\n          echo "Pick: $pick"\n          echo "pick=$pick" >>"$GITHUB_OUTPUT"' "$(job plan)"
for k in previous tip qa_go; do
  contains "plan: $k is one line" "echo \"$k=\${$k//[\$'\\r\\n']/ }\"" "$(job plan)"
done
decision=$'WAIT a\nstep=tag\r'
check 'the one-line guard turns a line break into a space' 'WAIT a step=tag ' "${decision//[$'\r\n']/ }"
check 'the format error never echoes bad_version' no "$(job plan | grep -E '::error::.*BAD_VERSION|::error::.*bad_version }' >/dev/null && echo yes || echo no)"

# Wake-ups (ledger 261219-120000; Security, Dec 19). Every workflow_run entry
# names a workflow that exists; only a trusted wake reaches `plan`, and nothing
# of the waking run passes `due`.
listened=$(awk '/^  workflow_run:$/ {on = 1; next} on && /^  [a-z_]+:/ {exit} on && /^      - / {sub(/^      - /, ""); print}' "$wf")
check 'the release wakes on its own sub-workflows, release-qa and four scheduled ones' 11 "$(grep -c . <<<"$listened")"
check 'release-qa finishing wakes the release' yes "$(grep -qx 'release-qa' <<<"$listened" && echo yes || echo no)"
# GitHub drops many scheduled ticks (ledger 261221-151944): independent
# scheduled workflows wake the cut too. None of them runs once per pull request.
for n in red-budget release-watch review-redispatch ci-steward; do
  check "a scheduled workflow wakes the release: $n" yes "$(grep -qxF -- "$n" <<<"$listened" && echo yes || echo no)"
  f=$(grep -lxF -- "name: $n" "$repo_root"/.github/workflows/*.yml)
  check "$n runs on a schedule" yes "$(grep -qE '^  schedule:$' "$f" && echo yes || echo no)"
  check "$n never runs for a pull request" no "$(grep -qE '^  (pull_request|pull_request_target|merge_group):' "$f" && echo yes || echo no)"
done
names=$(sed -n 's/^name: *//p' "$repo_root"/.github/workflows/*.yml "$repo_root"/.github/workflows/*.yaml 2>/dev/null)
while read -r n; do
  check "workflow_run names an existing workflow: $n" yes "$(grep -qxF -- "$n" <<<"$names" && echo yes || echo no)"
done <<<"$listened"
# What can start a wake source (Security, Dec 21). Every workflow the release
# wakes on, and every workflow that in turn wakes one of those, starts only from
# a schedule, a dispatch, a push or such a workflow_run: nothing an outsider
# can start (a pull request, a comment, an issue, a fork, a star). The trust
# step below refuses those events as well; this keeps them out of the sources.
# on_keys <file>: the trigger names under a block `on:`; INLINE for any other form.
on_keys() {
  awk '/^on:/ {if ($0 != "on:") {print "INLINE"; exit} on = 1; next}
    on && /^[^ #]/ {exit} on && /^  [A-Za-z_]+:/ {sub(/^  /, ""); sub(/:.*/, ""); print}' "$1"
}
# wr_sources <file>: the workflows its `on.workflow_run` names, either list form.
wr_sources() {
  awk '/^on:$/ {on = 1; next} on && /^[^ #]/ {exit}
    on && /^  [A-Za-z_]+:/ {w = ($0 ~ /^  workflow_run:/); l = 0; next}
    w && /^    workflows:/ {s = $0; sub(/^    workflows: */, "", s); sub(/ +#.*/, "", s)
      if (s == "") {l = 1; next}
      gsub(/[][]/, "", s); n = split(s, a, ",")
      for (i = 1; i <= n; i++) {x = a[i]; gsub(/^ +| +$/, "", x); gsub(/["\047]/, "", x); print x}
      next}
    w && l && /^      - / {x = $0; sub(/^      - /, "", x); sub(/ +#.*/, "", x); gsub(/["\047]/, "", x); print x; next}
    w && l && /^    [A-Za-z_]/ {l = 0}' "$1"
}
check 'wr_sources reads the release list itself' "$listened" "$(wr_sources "$wf")"
check 'wr_sources reads the inline form' $'Release Publish\nCLI Smoke Test' \
  "$(wr_sources "$repo_root/.github/workflows/release-watch.yml")"
queue=$listened
seen=''
while [ -n "$queue" ]; do
  n=$(head -n 1 <<<"$queue")
  queue=$(tail -n +2 <<<"$queue")
  grep -qxF -- "$n" <<<"$seen" && continue
  seen=$(printf '%s\n%s' "$seen" "$n")
  files=$(grep -lxF -- "name: $n" "$repo_root"/.github/workflows/*.yml "$repo_root"/.github/workflows/*.yaml 2>/dev/null)
  check "wake source has one workflow file: $n" 1 "$(grep -c . <<<"$files")"
  f=$(head -n 1 <<<"$files")
  [ -n "$f" ] || continue
  keys=$(on_keys "$f")
  check "wake source has triggers in block form: $n" yes "$([ -n "$keys" ] && [ "$keys" = "$(grep -vx INLINE <<<"$keys")" ] && echo yes || echo no)"
  check "wake source starts only from a schedule, a dispatch, a push or a workflow_run: $n" '' \
    "$(grep -vxE 'schedule|workflow_dispatch|push|workflow_run' <<<"$keys" | paste -sd' ' -)"
  if grep -qx workflow_run <<<"$keys"; then
    src=$(wr_sources "$f")
    check "wake source names what wakes it: $n" yes "$([ -n "$src" ] && echo yes || echo no)"
    queue=$(printf '%s\n%s' "$queue" "$src" | grep .)
  fi
done
# Today: the seven release workflows and the four scheduled wakes; release-watch
# and review-redispatch also wake on Release Publish and CLI Smoke Test, which
# are already sources. None of the eleven runs for a pull request.
check 'every wake source, one hop on, was read' 11 "$(grep -c . <<<"$seen")"
contains 'due goes on only for a schedule or a trusted event' \
  "contains(fromJSON('[\"schedule\",\"workflow_dispatch\",\"workflow_run\",\"push\"]'), github.event.workflow_run.event)" "$(job due)"
contains 'plan needs a trusted wake, never the slot alone' \
  "(needs.due.result == 'success' && needs.due.outputs.trusted == 'true'))" "$(job plan)"
check 'plan runs for no pull request wake: no other way in' 0 "$(job plan | grep -c "needs.due.outputs.due == 'true')")"
contains 'plan passes the slot to decide' "SLOT_DUE: \${{ github.event_name == 'workflow_dispatch' || needs.due.outputs.due == 'true' }}" "$(job plan)"
check 'nothing of the waking run is read past due' 0 \
  "$(awk '/^  due:$/ {skip = 1; next} /^  [a-z-]+:$/ {skip = 0} !skip' "$wf" | grep -c 'github.event.workflow_run')"
check 'a queued wake never cancels a run part way' '  cancel-in-progress: false' "$(grep -A2 '^concurrency:' "$wf" | grep cancel-in-progress)"
contains 'slot-done records a cut only' "needs.plan.outputs.step == 'cut' &&" "$(job slot-done)"
check 'slot-done no longer waits on advance' '    needs: [due, plan, cut]' "$(job slot-done | grep '^    needs:')"
# The trust step itself, run as GitHub runs it.
trust=$(job due | awk '/name: Is this wake trusted\?/ {s = 1} s && /^        run: \|$/ {on = 1; next} on && /^      - / {exit} on {sub(/^          /, ""); print}')
trusted() { # <event> <run event> <head branch> <head repo>
  : >"$tmp/gho"
  EVENT=$1 RUN_EVENT=$2 RUN_BRANCH=$3 RUN_REPO=$4 REPO=dork-labs/dorkos GITHUB_OUTPUT=$tmp/gho bash -c "$trust" >/dev/null 2>&1
  sed -n 's/^trusted=//p' "$tmp/gho"
}
check 'trust: a schedule' true "$(trusted schedule '' '' '')"
check 'trust: Release Publish dispatched on main' true "$(trusted workflow_run workflow_dispatch main dork-labs/dorkos)"
check 'trust: the native artifact on its tag' true "$(trusted workflow_run workflow_dispatch v0.142.0 dork-labs/dorkos)"
check 'trust: CLI Smoke Test after a push to main' true "$(trusted workflow_run push main dork-labs/dorkos)"
check 'trust: never a pull request run' false "$(trusted workflow_run pull_request main dork-labs/dorkos)"
check 'trust: never a pull_request_target run' false "$(trusted workflow_run pull_request_target main dork-labs/dorkos)"
for ev in issue_comment issues discussion discussion_comment fork watch pull_request_review pull_request_review_comment merge_group repository_dispatch ''; do
  check "trust: never a run started by '$ev'" false "$(trusted workflow_run "$ev" main dork-labs/dorkos)"
done
check 'trust: never a feature branch' false "$(trusted workflow_run push feature/x dork-labs/dorkos)"
check 'trust: never a release branch' false "$(trusted workflow_run workflow_dispatch release/v0.142.0 dork-labs/dorkos)"
check 'trust: never a tag-like branch' false "$(trusted workflow_run workflow_dispatch v0.142.0-x dork-labs/dorkos)"
check 'trust: never a fork' false "$(trusted workflow_run push main someone/dorkos)"
check 'trust: never a dispatch of this file (it skips due)' false "$(trusted workflow_dispatch '' '' '')"

# The advance job (DOR-5574): one token per step, scoped to what it writes;
# main's tools, the mentions check included; inputs through env only.
adv=$(job advance)
mint() { awk -v id="id: $1" '$0 ~ id {on = 1} on && /^      - / && !($0 ~ id) && seen {exit} on {seen = 1; print}' <<<"$adv"; }
check 'surfaces token: contents write only' '          permission-contents: write' "$(mint surfaces-token | grep 'permission-')"
check 'back-merge token: contents and pull requests write only' $'          permission-contents: write\n          permission-pull-requests: write' "$(mint backmerge-token | grep 'permission-')"
check 'tag token: contents write only' '          permission-contents: write' "$(mint tag-token | grep 'permission-')"
check 'dispatch token: actions write only' '          permission-actions: write' "$(mint dispatch-token | grep 'permission-')"
check 'every app token is for this repository only' 5 "$(grep -c 'repositories: ${{ github.event.repository.name }}' <<<"$adv")"
contains 'advance: actions write for the fallback dispatches, and the refusal issue' $'    permissions:\n      contents: read\n      # Reads the surface and Homebrew runs, and dispatches when the dispatch\n      # app token cannot be minted (the fallback). Drop to `read` once the\n      # merge-tail app has Actions: write.\n      actions: write\n      # The one issue a refused surfaces or back-merge step opens.\n      issues: write\n    env:' "$adv"
# The dispatch token (DOR-5739): minted only for a step that dispatches and
# only once it left something to dispatch; read in one place, a step that runs
# nothing but the literal dispatches.
contains 'dispatch token: minted only for qa, tag, publish, surfaces and homebrew, with something to dispatch' \
  $'contains(fromJSON(\'["qa","tag","publish","surfaces","homebrew"]\'), needs.plan.outputs.step) &&\n          steps.take.outputs.dispatch != \'\'' "$(mint dispatch-token)"
check 'dispatch token: read once in the whole file' 1 "$(grep -c 'dispatch-token.outputs.token' "$wf")"
dstep=$(awk '/name: Dispatch the step.s workflows/ {on = 1} on && /^      - / && seen {exit} on {seen = 1; print}' <<<"$adv")
contains 'dispatch token: GH_TOKEN of the dispatch step, the workflow token when it was not minted' \
  '          GH_TOKEN: ${{ steps.dispatch-token.outputs.token || github.token }}' "$dstep"
check 'dispatch token: the mint may fail (until the app has Actions: write)' '        continue-on-error: true' \
  "$(mint dispatch-token | grep 'continue-on-error')"
check 'dispatch step: runs with something to dispatch, minted or not, the qa step too' \
  $'        if: >-\n          contains(fromJSON(\'["qa","tag","publish","surfaces","homebrew"]\'), needs.plan.outputs.step) &&\n          steps.take.outputs.dispatch != \'\'' \
  "$(grep -A2 '^        if:' <<<"$dstep")"
check 'dispatch step: its if no longer needs the mint' no "$(grep -A2 '^        if:' <<<"$dstep" | grep -F 'dispatch-token' >/dev/null && echo yes || echo no)"
contains 'dispatch step: knows whether the app token was minted' "          APP_TOKEN_MINTED: \${{ steps.dispatch-token.outcome == 'success' }}" "$dstep"
check 'dispatch step: runs no repo script, writes no env or output' no \
  "$(grep -qE 'tools/|bash |\./|GITHUB_ENV|GITHUB_OUTPUT|GITHUB_PATH|node |python' <<<"$dstep" && echo yes || echo no)"
check 'every dispatch in the workflow is in the dispatch step' "6 6" \
  "$(grep -cE '^ +gh workflow run' "$wf") $(grep -cE '^ +gh workflow run' <<<"$dstep")"
check 'every dispatch names a fixed workflow file, on main or v$VERSION' 6 \
  "$(grep -cE 'gh workflow run (release-qa|browser-native-release-artifact|release-publish|desktop-release|publish-docker|update-homebrew)\.yml --repo "\$REPO" --ref (main|"v\$VERSION")( |$)' <<<"$dstep")"
check 'dispatch step: the version is checked before the first dispatch' yes \
  "$(awk '/\[\[ "\$VERSION" =~ \^\(0\|\[1-9\]\[0-9\]\*\)/ && !v {v = NR} /gh workflow run/ && !d {d = NR} END {print (v && d && v < d) ? "yes" : "no"}' <<<"$dstep")"
check 'the scripts dispatch nothing themselves' 0 "$(grep -c '"$GH" workflow run' "$SCRIPT")"
# The dispatch step itself, run as GitHub runs it, with a gh that only logs.
drun=$(awk '/^        run: \|$/ {on = 1; next} on {sub(/^          /, ""); print}' <<<"$dstep")
# The fake gh logs each dispatch in dlog and its token in dlog.tok, and each
# run-list read in dlog.api with its token; the Nth read of a
# workflow's runs (LISTED_AT, default 1) and later ones list a new run of it.
# With RUN_URL set it prints the new run's URL, as gh 2.x does, for run
# 4242<n>; runs/<id> answers that run, through the step's own --jq, from the
# RUN_SHOWN_AT-th read on (default 1), and nothing before: its path, event
# workflow_dispatch and the ref it was dispatched on, unless RUN_PATH,
# RUN_EVENT or RUN_BRANCH ('null' for a JSON null) override them.
mkdir -p "$tmp/dbin"
cat >"$tmp/dbin/gh" <<'EOF'
#!/usr/bin/env bash
if [ "$1 $2" = "workflow run" ]; then
  printf '%s\n' "$*" >>"$DLOG"
  printf '%s\n' "$GH_TOKEN" >>"$DLOG.tok"
  if [ -n "${RUN_URL:-}" ]; then
    id=4242$(grep -c . "$DLOG")
    # <workflow> --repo <repo> --ref <ref>: the file and the ref, one a line.
    printf '%s\n%s\n' "$3" "$7" >"$DLOG.run.$id"
    echo "$RUN_URL/actions/runs/$id"
  fi
  exit 0
fi
[ "$1" = api ] || exit 1
printf '%s %s\n' "$GH_TOKEN" "$2" >>"$DLOG.api"
case "$2" in
  */actions/runs/*)
    id=${2##*/}
    [ "$(grep -c '/actions/runs/' "$DLOG.api")" -ge "${RUN_SHOWN_AT:-1}" ] && [ -f "$DLOG.run.$id" ] || {
      echo 'gh: Not Found (HTTP 404)' >&2
      exit 1
    }
    jq -n --arg p "${RUN_PATH:-.github/workflows/$(sed -n 1p "$DLOG.run.$id")}" \
      --arg e "${RUN_EVENT:-workflow_dispatch}" --arg b "${RUN_BRANCH:-$(sed -n 2p "$DLOG.run.$id")}" \
      '{path: $p, event: $e, head_branch: (if $b == "null" then null else $b end)}' | jq -r "$4"
    exit 0
    ;;
esac
wf=${2#*/workflows/}
wf=${wf%%/*}
n=$(grep -c "/workflows/$wf/" "$DLOG.api")
case "$wf" in desktop-release.yml) t='Desktop Release v0.142.0' ;; publish-docker.yml) t='Publish Docker Image v0.142.0' ;;
  release-qa.yml) t=${QA_TITLE:-"release-qa v0.142.0 $P $TIP"} ;; *) t=x ;; esac
runs="{\"created_at\":\"2000-01-01T00:00:00Z\",\"display_title\":\"$t\"}"
[ "$n" -lt "${LISTED_AT:-1}" ] || runs="$runs,{\"created_at\":\"2999-01-01T00:00:00Z\",\"display_title\":\"$t\"}"
echo "{\"workflow_runs\":[$runs]}" | jq -r "$4"
EOF
chmod +x "$tmp/dbin/gh"
dispatched() { # <STEP> <VERSION> <DISPATCH> [TIP] [BASE] [P]: rc, then each dispatch
  : >"$tmp/dlog"
  : >"$tmp/dlog.api"
  : >"$tmp/dlog.tok"
  # FALLBACK=1: no app token was minted, so GH_TOKEN is the workflow token.
  local tok=app-token minted=true
  [ -z "${FALLBACK:-}" ] || tok=wf-token minted=false
  PATH="$tmp/dbin:$PATH" DLOG=$tmp/dlog DISPATCH_POLL_SECONDS=0 GH_TOKEN=$tok APP_TOKEN_MINTED=$minted READ_TOKEN=wf-token \
    STEP=$1 VERSION=$2 DISPATCH=$3 TIP=${4:-} BASE=${5:-} P=${6:-} REPO=made-up/repo bash -c "$drun" >"$tmp/d.out" 2>&1
  echo "$? $(paste -sd'|' - <"$tmp/dlog")"
}
check 'dispatch step: the tag starts the artifact build on the tag' \
  '0 workflow run browser-native-release-artifact.yml --repo made-up/repo --ref v0.142.0' "$(dispatched tag 0.142.0 browser-native-release-artifact.yml)"
check 'dispatch step: publish on main with the tip and base' \
  "0 workflow run release-publish.yml --repo made-up/repo --ref main -f version=0.142.0 -f expected_sha=$B -f mode=routine -f base=$A" \
  "$(dispatched publish 0.142.0 release-publish.yml "$B" "$A")"
check 'dispatch step: both surfaces' \
  '0 workflow run desktop-release.yml --repo made-up/repo --ref main -f tag=v0.142.0|workflow run publish-docker.yml --repo made-up/repo --ref main -f tag=v0.142.0' \
  "$(dispatched surfaces 0.142.0 'desktop-release.yml publish-docker.yml')"
check 'dispatch step: Homebrew' '0 workflow run update-homebrew.yml --repo made-up/repo --ref main -f tag=v0.142.0' \
  "$(dispatched homebrew 0.142.0 update-homebrew.yml)"
check 'dispatch step: a version that is not X.Y.Z dispatches nothing' '1 ' "$(dispatched tag 0.142.0-x browser-native-release-artifact.yml)"
check 'dispatch step: publish with a tip that is not a SHA dispatches nothing' '1 ' "$(dispatched publish 0.142.0 release-publish.yml main "$A")"
check 'dispatch step: a workflow another step names dispatches nothing' '1 ' "$(dispatched surfaces 0.142.0 update-homebrew.yml)"
check 'dispatch step: any other name dispatches nothing' '1 ' "$(dispatched surfaces 0.142.0 deploy.yml)"
# It waits until GitHub lists the run it started, reading with the workflow token.
check 'dispatch step: each run list read where facts reads it, with the workflow token' \
  "wf-token repos/made-up/repo/actions/workflows/desktop-release.yml/runs?event=workflow_dispatch&branch=main&per_page=50|wf-token repos/made-up/repo/actions/workflows/publish-docker.yml/runs?event=workflow_dispatch&branch=main&per_page=50" \
  "$(dispatched surfaces 0.142.0 'desktop-release.yml publish-docker.yml' >/dev/null; paste -sd'|' - <"$tmp/dlog.api")"
check 'dispatch step: the artifact run is looked for on its tag' yes \
  "$(dispatched tag 0.142.0 browser-native-release-artifact.yml >/dev/null; grep -qxF 'wf-token repos/made-up/repo/actions/workflows/browser-native-release-artifact.yml/runs?branch=v0.142.0&event=workflow_dispatch&per_page=20' "$tmp/dlog.api" && echo yes || echo no)"
check 'dispatch step: the publish run is looked for in the list facts reads' yes \
  "$(dispatched publish 0.142.0 release-publish.yml "$B" "$A" >/dev/null; grep -qxF 'wf-token repos/made-up/repo/actions/workflows/release-publish.yml/runs?per_page=10' "$tmp/dlog.api" && echo yes || echo no)"
check 'dispatch step: the Homebrew run is looked for from the dispatch time on' yes \
  "$(dispatched homebrew 0.142.0 update-homebrew.yml >/dev/null; grep -qE '^wf-token repos/made-up/repo/actions/workflows/update-homebrew.yml/runs\?event=workflow_dispatch&branch=main&created=%3E%3D[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]{8}Z&per_page=1$' "$tmp/dlog.api" && echo yes || echo no)"
check 'dispatch step: the run listed on the second read: success' \
  '0 workflow run update-homebrew.yml --repo made-up/repo --ref main -f tag=v0.142.0 2' \
  "$(LISTED_AT=2 dispatched homebrew 0.142.0 update-homebrew.yml) $(grep -c . "$tmp/dlog.api")"
check 'dispatch step: a run never listed fails the step after 18 reads' \
  '1 workflow run update-homebrew.yml --repo made-up/repo --ref main -f tag=v0.142.0 18' \
  "$(LISTED_AT=99 dispatched homebrew 0.142.0 update-homebrew.yml) $(grep -c . "$tmp/dlog.api")"
contains 'dispatch step: a run never listed says so' '::error::daily-release: dispatched update-homebrew.yml for v0.142.0, but GitHub listed no run of it within 90 s' "$(cat "$tmp/d.out")"
check 'dispatch step: the second dispatch waits for the first run to show' \
  '1 workflow run desktop-release.yml --repo made-up/repo --ref main -f tag=v0.142.0' \
  "$(LISTED_AT=99 dispatched surfaces 0.142.0 'desktop-release.yml publish-docker.yml')"
# gh prints the new run's URL: the run is confirmed by its id, never by the
# lagging list (Dec 21: run 50705851924 never listed in 90 s).
u=https://github.com/made-up/repo
check 'dispatch step: a printed URL confirms the run by id, no list read' \
  '0 workflow run desktop-release.yml --repo made-up/repo --ref main -f tag=v0.142.0 wf-token repos/made-up/repo/actions/runs/42421' \
  "$(RUN_URL=$u LISTED_AT=99 dispatched surfaces 0.142.0 desktop-release.yml) $(paste -sd'|' - <"$tmp/dlog.api")"
contains 'dispatch step: it names the run it confirmed' 'Dispatched desktop-release.yml for v0.142.0; GitHub shows its run 42421.' "$(cat "$tmp/d.out")"
check 'dispatch step: both surfaces, each by its own id' \
  'wf-token repos/made-up/repo/actions/runs/42421|wf-token repos/made-up/repo/actions/runs/42422' \
  "$(RUN_URL=$u LISTED_AT=99 dispatched surfaces 0.142.0 'desktop-release.yml publish-docker.yml' >/dev/null; paste -sd'|' - <"$tmp/dlog.api")"
check 'dispatch step: a run shown on the third read by id: success' '0 3' \
  "$(RUN_URL=$u RUN_SHOWN_AT=3 dispatched homebrew 0.142.0 update-homebrew.yml | cut -d' ' -f1) $(grep -c . "$tmp/dlog.api")"
check 'dispatch step: a run id of another workflow fails at once' '1 1' \
  "$(RUN_URL=$u RUN_PATH=.github/workflows/deploy.yml dispatched homebrew 0.142.0 update-homebrew.yml | cut -d' ' -f1) $(grep -c . "$tmp/dlog.api")"
contains 'dispatch step: a run of another workflow says so' '::error::daily-release: dispatched update-homebrew.yml for v0.142.0, but run 42421 is not a run of it' "$(cat "$tmp/d.out")"
# The run read back by id must be a dispatch, on the ref the dispatch named
# (Security, Dec 21): main, or the tag for the native artifact build.
check 'dispatch step: right workflow, event and branch: success' '0 1' \
  "$(RUN_URL=$u dispatched homebrew 0.142.0 update-homebrew.yml | cut -d' ' -f1) $(grep -c . "$tmp/dlog.api")"
check 'dispatch step: the artifact run on its tag: success' '0 1' \
  "$(RUN_URL=$u dispatched tag 0.142.0 browser-native-release-artifact.yml | cut -d' ' -f1) $(grep -c . "$tmp/dlog.api")"
for ev in push pull_request workflow_run schedule null; do
  check "dispatch step: a run started by $ev fails at once" '1 1' \
    "$(RUN_URL=$u RUN_EVENT=$ev dispatched homebrew 0.142.0 update-homebrew.yml | cut -d' ' -f1) $(grep -c . "$tmp/dlog.api")"
done
contains 'dispatch step: a run of another event says so' '::error::daily-release: dispatched update-homebrew.yml for v0.142.0, but run 42421 is not a dispatch of it on main; the next wake reads the state again.' "$(cat "$tmp/d.out")"
for br in feature/x release/v0.142.0 v0.142.0 main-x null; do
  check "dispatch step: a main dispatch whose run is on $br fails at once" '1 1' \
    "$(RUN_URL=$u RUN_BRANCH=$br dispatched homebrew 0.142.0 update-homebrew.yml | cut -d' ' -f1) $(grep -c . "$tmp/dlog.api")"
done
for br in main v0.142.1 v0.142.0-x null; do
  check "dispatch step: the artifact dispatch whose run is on $br fails at once" '1 1' \
    "$(RUN_URL=$u RUN_BRANCH=$br dispatched tag 0.142.0 browser-native-release-artifact.yml | cut -d' ' -f1) $(grep -c . "$tmp/dlog.api")"
done
contains 'dispatch step: a run on another ref says so' '::error::daily-release: dispatched browser-native-release-artifact.yml for v0.142.0, but run 42421 is not a dispatch of it on v0.142.0; the next wake reads the state again.' "$(cat "$tmp/d.out")"
check 'dispatch step: a branch with a field separator in it fails at once' '1 1' \
  "$(RUN_URL=$u RUN_BRANCH='main|main' dispatched homebrew 0.142.0 update-homebrew.yml | cut -d' ' -f1) $(grep -c . "$tmp/dlog.api")"
check 'dispatch step: a run id never shown fails after 18 reads' '1 18' \
  "$(RUN_URL=$u RUN_SHOWN_AT=99 dispatched homebrew 0.142.0 update-homebrew.yml | cut -d' ' -f1) $(grep -c . "$tmp/dlog.api")"
contains 'dispatch step: a run id never shown says so' '::error::daily-release: dispatched update-homebrew.yml for v0.142.0 as run 42421, but GitHub showed no such run within 90 s' "$(cat "$tmp/d.out")"
check 'dispatch step: a URL for another repository is no URL: the list is read' \
  "0 wf-token repos/made-up/repo/actions/workflows/desktop-release.yml/runs?event=workflow_dispatch&branch=main&per_page=50" \
  "$(RUN_URL=https://github.com/someone/else dispatched surfaces 0.142.0 desktop-release.yml | cut -d' ' -f1) $(paste -sd'|' - <"$tmp/dlog.api")"
check 'dispatch step: no URL printed: the list is read, never a run id' 'no' \
  "$(dispatched homebrew 0.142.0 update-homebrew.yml >/dev/null; grep -qF '/actions/runs/' "$tmp/dlog.api" && echo yes || echo no)"
# A glob in the names never expands (set -f): a file named like a workflow in
# the working folder does not turn a pattern into a dispatch.
mkdir -p "$tmp/globdir"
: >"$tmp/globdir/update-homebrew.yml"
check 'dispatch step: a glob in the names expands to nothing' 1 \
  "$(cd "$tmp/globdir" && dispatched homebrew 0.142.0 'update-homebrew.y?l' | cut -c1)"
check 'both name loops run with globbing off' 2 "$(grep -cE '^          set -f$' <<<"$adv")"
# Both ways: the app token when it was minted; else the workflow token, warned.
dispatched homebrew 0.142.0 update-homebrew.yml >/dev/null
check 'dispatch step: minted: the app token dispatches, no warning' 'app-token no' \
  "$(paste -sd'|' - <"$tmp/dlog.tok") $(grep -qF '::warning::' "$tmp/d.out" && echo yes || echo no)"
check 'dispatch step: no app token: still dispatches' '0 workflow run update-homebrew.yml --repo made-up/repo --ref main -f tag=v0.142.0' \
  "$(FALLBACK=1 dispatched homebrew 0.142.0 update-homebrew.yml)"
check 'dispatch step: no app token: the workflow token dispatches' wf-token "$(paste -sd'|' - <"$tmp/dlog.tok")"
contains 'dispatch step: no app token: it warns the finish wakes nothing' \
  "::warning::daily-release: no dispatch app token (the merge-tail app needs Actions: write), so this dispatches with the workflow token. Its run's finish will not wake the release; the 20-minute net carries the next step." \
  "$(cat "$tmp/d.out")"
# release-qa.yml (DOR-5740): the qa step only, on main, with the version, P and tip.
check 'dispatch step: QA starts release-qa on main with the version, P and tip' \
  "0 workflow run release-qa.yml --repo made-up/repo --ref main -f version=0.142.0 -f p=$A -f tip=$B" \
  "$(dispatched qa 0.142.0 release-qa.yml "$B" '' "$A")"
check 'dispatch step: the release-qa run is looked for among dispatches on main' \
  'wf-token repos/made-up/repo/actions/workflows/release-qa.yml/runs?event=workflow_dispatch&branch=main&per_page=50' \
  "$(dispatched qa 0.142.0 release-qa.yml "$B" '' "$A" >/dev/null; cat "$tmp/dlog.api")"
check 'dispatch step: release-qa from another step dispatches nothing' '1 ' "$(dispatched tag 0.142.0 release-qa.yml "$B" '' "$A")"
check 'dispatch step: release-qa with a short P dispatches nothing' '1 ' "$(dispatched qa 0.142.0 release-qa.yml "$B" '' "${A:0:12}")"
check 'dispatch step: release-qa with no P dispatches nothing' '1 ' "$(dispatched qa 0.142.0 release-qa.yml "$B")"
check 'dispatch step: release-qa with a short tip dispatches nothing' '1 ' "$(dispatched qa 0.142.0 release-qa.yml "${B:0:12}" '' "$A")"
check 'dispatch step: release-qa with no tip dispatches nothing' '1 ' "$(dispatched qa 0.142.0 release-qa.yml '' '' "$A")"
check 'dispatch step: the QA step dispatches nothing else' '1 ' "$(dispatched qa 0.142.0 update-homebrew.yml "$B" '' "$A")"
check 'dispatch step: a release-qa run is listed only under its exact run name' \
  "1 workflow run release-qa.yml --repo made-up/repo --ref main -f version=0.142.0 -f p=$A -f tip=$B" \
  "$(QA_TITLE="release-qa v0.142.0 $A" dispatched qa 0.142.0 release-qa.yml "$B" '' "$A")"
check 'dispatch step: a run for the same P at another tip is not the one it started' \
  "1 workflow run release-qa.yml --repo made-up/repo --ref main -f version=0.142.0 -f p=$A -f tip=$B" \
  "$(QA_TITLE="release-qa v0.142.0 $A $C" dispatched qa 0.142.0 release-qa.yml "$B" '' "$A")"
contains 'advance: qa sets the dispatch, its P and its tip' $'            qa)\n              # release-qa.yml re-derives P on main, and fails when it differs\n              # or the branch is no longer at this tip.\n              [[ "$QA_P" =~ ^[0-9a-f]{40}$ ]] || exit 1\n              [[ "$QA_TIP" =~ ^[0-9a-f]{40}$ ]] || exit 1\n              dispatch=release-qa.yml\n              { echo "p=$QA_P"; echo "tip=$QA_TIP"; } >>"$GITHUB_OUTPUT"' "$adv"
contains 'advance: P comes from the plan through env' '      QA_P: ${{ needs.plan.outputs.p }}' "$adv"
contains 'advance: the tip comes from the plan through env' '      QA_TIP: ${{ needs.plan.outputs.qa_tip }}' "$adv"
contains 'plan: qa_tip is the step summary output, apart from the tag tip' '      qa_tip: ${{ steps.plan.outputs.qa_tip }}' "$(job plan)"
contains 'plan: the tag tip is still the one decide read' '      tip: ${{ steps.decide.outputs.tip }}' "$(job plan)"
contains 'advance runs the qa step' "contains(fromJSON('[\"qa\",\"tag\",\"publish\",\"surfaces\",\"homebrew\",\"backmerge\",\"rebackmerge\"]'), needs.plan.outputs.step)" "$adv"
# The plan's outputs for `QA <X.Y.Z> <P> <tip>`: the step, its version, P and tip.
mkdir -p "$tmp/rt"
stepout() {
  local decision=$1
  env -u LIVE_VAR -u PLAN_EXIT DECISION="$decision" P='' RUNNER_TEMP="$tmp/rt" "$SCRIPT" step-outputs 2>/dev/null | grep -E '^(step|version|p|qa_tip)=' | paste -sd' ' -
}
check 'step outputs: QA names the step, version, P and tip' "step=qa version=0.142.0 p=$A qa_tip=$B" "$(stepout "QA 0.142.0 $A $B")"
check 'step outputs: a QA with no tip (the old form) is no step' 'step=none version= p= qa_tip=' "$(stepout "QA 0.142.0 $A")"
check 'step outputs: a QA with a short tip is no step' 'step=none version= p= qa_tip=' "$(stepout "QA 0.142.0 $A ${B:0:12}")"
check 'step outputs: a QA with a short P is no step' 'step=none version= p= qa_tip=' "$(stepout "QA 0.142.0 ${A:0:12} $B")"
check 'step outputs: a QA with more after it is no step' 'step=none version= p= qa_tip=' "$(stepout "QA 0.142.0 $A $B x")"
check 'step outputs: a QA with a bad version is no step' 'step=none version= p= qa_tip=' "$(stepout "QA 0.142 $A $B")"
check 'step outputs: TAG names no QA tip' 'step=tag version=0.142.0 p= qa_tip=' "$(stepout "TAG 0.142.0")"
contains 'the summary names the release-qa dispatch' "Decision: **QA for v0.142.0**: dispatch \`release-qa.yml\` on main with \`version=0.142.0\`, \`p=$A\` and \`tip=$B\`" \
  "$(env -u LIVE_VAR DECISION="QA 0.142.0 $A $B" RUNNER_TEMP="$tmp/rt" "$SCRIPT" step-outputs 2>&1 >/dev/null)"
check 'dispatch step: the read token is the workflow token' '          READ_TOKEN: ${{ github.token }}' "$(grep 'READ_TOKEN:' <<<"$dstep")"
check 'dispatch step: every gh api call carries READ_TOKEN' "$(grep -c 'gh api' <<<"$dstep")" "$(grep -c 'GH_TOKEN=$READ_TOKEN gh api' <<<"$dstep")"
contains "advance: main's tools at github.sha" $'          ref: ${{ github.sha }}\n          path: tools' "$adv"
contains 'advance: the mentions check comes from main' '            .claude/scripts/release_mentions.py' "$adv"
contains 'advance: main checked out by the SHA it read' '          ref: ${{ steps.base.outputs.b }}' "$adv"
contains 'advance: B reaches the step through env' '          B: ${{ steps.base.outputs.b }}' "$adv"
check 'advance: no expression inside a run block' no \
  "$(awk '/^        run: \|/ {on = 1; next} on && /^      - / {on = 0} on && /\$\{\{/ {found = 1} END {print (found ? "yes" : "no")}' <<<"$adv")"
contains 'advance: surfaces with its own token' 'APP_TOKEN=$SURFACES_TOKEN bash tools/scripts/daily-release.sh surfaces "$VERSION"' "$adv"
contains 'advance: back-merge with its own token, on the checkout of B' 'APP_TOKEN=$BACKMERGE_TOKEN bash tools/scripts/daily-release.sh backmerge "$VERSION" main "$B"' "$adv"
contains 'advance: Homebrew with the workflow token only' 'bash tools/scripts/daily-release.sh homebrew "$VERSION"' "$adv"
contains 'the plan job passes homebrew on' 'cut | rollback | qa | tag | publish | surfaces | homebrew | backmerge | rebackmerge)' "$(cat "$repo_root/scripts/release/daily-release-summary.sh")"
# The run titles the facts look for are the ones the surface workflows set.
dr=$(sed -n "s/^DESKTOP_RUN='\(.*\)'$/\1/p" "$SCRIPT")
dk=$(sed -n "s/^DOCKER_RUN='\(.*\)'$/\1/p" "$SCRIPT")
contains 'desktop-release.yml titles its run as the facts read it' "run-name: $dr \${{ inputs.tag }}\${{ (inputs.dry_run || !inputs.sign) && ' (rehearsal)' || '' }}" \
  "$(cat "$repo_root/.github/workflows/desktop-release.yml")"
contains 'publish-docker.yml titles its run as the facts read it' "run-name: $dk \${{ inputs.tag }}" \
  "$(cat "$repo_root/.github/workflows/publish-docker.yml")"

# The post-publish check's wake (ledger 261223-222053): its dispatched publish
# runs start no workflow_run, so the release dispatches release-postpub.yml
# itself: a read-only job asks release-postpub.sh `wake` (its own fixtures in
# scripts/test-release-postpub.sh), then one literal dispatch.
pd=$(job postpub-due)
pw=$(job postpub-wake)
perms() { awk '/^    permissions:$/ {on = 1; next} on && /^    [a-z]/ {exit} on && !/^ *#/ {print}' | paste -sd'|' -; }
check 'postpub-due: after advance, so a Homebrew dispatch this run made reads as going' '    needs: [plan, advance]' \
  "$(grep '^    needs:' <<<"$pd")"
contains 'postpub-due: only when live, never on a rehearsal, and after a skipped advance too' \
  $'    if: >-\n      !cancelled() && needs.plan.result == \'success\' && needs.plan.outputs.live == \'true\' &&\n      !inputs.rehearse\n' "$pd"
check 'postpub-due: reads contents, issues and actions, and writes nothing' '      contents: read|      issues: read|      actions: read' \
  "$(perms <<<"$pd")"
contains "postpub-due: main's copy of the script, without stored credentials" \
  $'          ref: ${{ github.sha }}\n          path: tools\n          persist-credentials: false\n          sparse-checkout: |\n            scripts/release/release-postpub.sh\n' "$pd"
check 'postpub-due: runs the wake question' '        run: bash tools/scripts/release/release-postpub.sh wake' "$(grep 'run:' <<<"$pd")"
contains 'postpub-due: hands on the answer' '      wake: ${{ steps.wake.outputs.wake }}' "$pd"
check "postpub-wake: only when due's answer is wake" \
  "    if: \"!cancelled() && needs.postpub-due.result == 'success' && needs.postpub-due.outputs.wake == 'true'\"" \
  "$(grep '^    if:' <<<"$pw")"
check 'postpub-wake: actions write and nothing else' '      actions: write' "$(perms <<<"$pw")"
check 'postpub-wake: no checkout, no action, no script' 0 "$(grep -cE 'uses:|tools/|bash ' <<<"$pw")"
check 'postpub-wake: one literal dispatch of release-postpub.yml, on main' \
  '        run: gh workflow run release-postpub.yml --repo "$REPO" --ref main' "$(grep 'run:' <<<"$pw")"
check 'postpub-wake: with the workflow token' '          GH_TOKEN: ${{ github.token }}' "$(grep 'GH_TOKEN:' <<<"$pw")"
check 'release-postpub.yml is dispatched in that one place' '1 1' \
  "$(grep -c 'gh workflow run release-postpub' "$wf") $(grep -c 'gh workflow run release-postpub' <<<"$pw")"
check 'neither postpub job reads a secret or an environment' 0 "$(grep -cE 'secrets\.|environment:' <<<"$pd$pw")"
check 'neither postpub job has an expression inside a run' 0 "$(grep -E '^ +run: ' <<<"$pd$pw" | grep -c '\${{')"
check 'release-postpub never wakes the release (no loop)' no "$(grep -qx 'release-postpub' <<<"$listened" && echo yes || echo no)"
check 'every job has a time limit' "$(grep -cE '^  [A-Za-z0-9_-]+:$' <<<"$(awk '/^jobs:$/ {on = 1; next} on' "$wf")")" \
  "$(grep -c '^    timeout-minutes:' "$wf")"

# --- usage ---
"$SCRIPT" >/dev/null 2>&1
check 'no arguments is a usage error' 2 "$?"
"$SCRIPT" pick latest >/dev/null 2>&1
check 'pick needs a version' 2 "$?"
"$SCRIPT" facts extra >/dev/null 2>&1
check 'facts takes no arguments' 2 "$?"
"$SCRIPT" commits "$tmp/repo" 0.141.0 abc >/dev/null 2>&1
check 'commits needs a full sha' 2 "$?"

echo "daily-release fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
