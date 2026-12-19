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
  *"/git/commits/"*) f=rcommit ;;
  *"/compare/main...v"*) f=comparetag ;;
  *"/compare/main..."*) f=compare ;;
  *"/compare/"*) f=comparebr ;;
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
  facts) echo "{\"p\":\"$3\"}"; [ "$3" != "${GATE_UNREADABLE:-}" ] || exit 2 ;;
  decide) p=$(jq -r .p "$2")
    if grep -qxF "$p" "$FX/ship"; then echo SHIP
    elif [ -f "$FX/signoffs" ] && grep -qxF "$p" "$FX/signoffs"; then echo "REFUSE ${SIGNOFF_REFUSAL:-no QA GO} for v0.141.0 at P $p; QA must post it for this exact version and full P on a release-ok issue, with its provenance line"
    else echo "REFUSE required check typecheck has no merge-queue run on P ${p:0:12}"; fi ;;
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
  echo "{\"parents\":[{\"sha\":\"$A\"}]}" >"$tmp/fx/rcommit"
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
rm "$tmp/fx/signoffs"
check 'facts makes no write call' no "$(grep -qE -- '--method|-X |-f ' "$GH_LOG" && echo yes || echo no)"

echo '[{"ref":"refs/tags/v0.142.0"}]' >"$tmp/fx/tags"
echo '{"workflow_runs":[{"created_at":"2026-11-24T15:30:00Z","status":"completed","conclusion":"failure"},{"created_at":"2026-11-24T16:00:00Z","status":"completed","conclusion":"success"}]}' >"$tmp/fx/artifact"
facts
check 'the newest artifact run counts' success "$(jq -r .inflight.artifact "$tmp/facts.json")"
check 'tagged and artifact green: publish' 'PUBLISH 0.142.0' "$("$SCRIPT" decide "$tmp/facts.json")"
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
echo '{"workflow_runs":[{"id":9}]}' >"$tmp/fx/homebrewruns"
NPM_ANSWER=0.142.0 facts
check 'released, Homebrew ran, no back-merge: back-merge' 'BACKMERGE 0.142.0' "$("$SCRIPT" decide "$tmp/facts.json")"
check 'the back-merge PR lookup is namespaced to this owner' yes "$(grep -qF 'pulls?state=all&head=made-up:release-backmerge/v0.142.0' "$GH_LOG" && echo yes || echo no)"
echo '[{"number":5,"state":"open","merged_at":null,"base":{"ref":"main","repo":{"id":1}},"head":{"ref":"release-backmerge/v0.142.0","repo":{"id":2}}}]' >"$tmp/fx/backmerge"
NPM_ANSWER=0.142.0 facts
check 'a back-merge PR from another repository is not the back-merge' none "$(jq -r .inflight.backmerge "$tmp/facts.json")"
echo '[{"number":5,"state":"closed","merged_at":null,"base":{"ref":"main","repo":{"id":1}},"head":{"ref":"release-backmerge/v0.142.0","repo":{"id":1}}},{"number":6,"state":"open","merged_at":null,"base":{"ref":"main","repo":{"id":1}},"head":{"ref":"release-backmerge/v0.142.0","repo":{"id":1}},"user":{"login":"dorian","type":"User"}}]' >"$tmp/fx/backmerge"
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
check 'a commit whose newest full run failed never reaches the gate' no "$(grep -qF "gate facts 0.141.0 $C" "$GH_LOG" && echo yes || echo no)"
check 'a cancelled full run never reaches the gate' no "$(grep -qF "gate facts 0.141.0 $D" "$GH_LOG" && echo yes || echo no)"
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
[app] api --method POST repos/made-up/repo/releases --input <f>
[wf] workflow run desktop-release.yml --repo made-up/repo --ref main -f tag=v0.142.0
[wf] workflow run publish-docker.yml --repo made-up/repo --ref main -f tag=v0.142.0" "$(calls)"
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

# Only the surface with no run for the tag is dispatched.
fx_steps
echo '{"workflow_runs":[{"display_title":"Desktop Release v0.142.0","status":"in_progress","created_at":"2026-11-24T16:00:00Z","id":4}]}' >"$tmp/fx/desktopruns"
step surfaces 0.142.0
check 'surfaces: desktop running: Docker only, no release read' "$R_REF
$RUNS
[wf] workflow run publish-docker.yml --repo made-up/repo --ref main -f tag=v0.142.0" "$(calls)"
echo '{"workflow_runs":[{"display_title":"Publish Docker Image v0.142.0","status":"completed","conclusion":"success","created_at":"2026-11-24T16:00:00Z","id":4}]}' >"$tmp/fx/dockerruns"
step surfaces 0.142.0
check 'surfaces: both have runs: nothing written' "0 " "$rc $(writes)"
fx_steps
GH_FAIL='workflow run' step surfaces 0.142.0
check 'surfaces: a failed dispatch fails the step' 2 "$rc"
fx_steps
APP_TOKEN='' step surfaces 0.142.0
check 'surfaces: no app token: usage error, no call' '2 ' "$rc $(cat "$GH_LOG")"

# HOMEBREW: published with its .dmg, then one dispatch with the workflow token.
fx_steps
echo '{"draft":false,"assets":[{"name":"DorkOS-0.142.0-arm64.dmg"}]}' >"$tmp/fx/releasetag"
step homebrew 0.142.0
check 'homebrew: reads the release, dispatches update-homebrew.yml' "0 [wf] api repos/made-up/repo/releases/tags/v0.142.0
[wf] workflow run update-homebrew.yml --repo made-up/repo --ref main -f tag=v0.142.0" "$rc $(calls)"
echo '{"draft":false,"assets":[{"name":"latest-mac.yml"}]}' >"$tmp/fx/releasetag"
step homebrew 0.142.0
check 'homebrew: no .dmg yet: no dispatch' '2 ' "$rc $(writes)"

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
  echo "{\"parents\":[{\"sha\":\"$A\"}]}" >"$tmp/fx/rcommit"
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
echo "{\"parents\":[{\"sha\":\"$A\"},{\"sha\":\"$C\"}]}" >"$tmp/fx/rcommit"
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
check 'the format error never echoes bad_version' no "$(job plan | grep -E '::error::.*BAD_VERSION|::error::.*bad_version }' >/dev/null && echo yes || echo no)"

# The advance job (DOR-5574): one token per step, scoped to what it writes;
# main's tools, the mentions check included; inputs through env only.
adv=$(job advance)
mint() { awk -v id="id: $1" '$0 ~ id {on = 1} on && /^      - / && !($0 ~ id) && seen {exit} on {seen = 1; print}' <<<"$adv"; }
check 'surfaces token: contents write only' '          permission-contents: write' "$(mint surfaces-token | grep 'permission-')"
check 'back-merge token: contents and pull requests write only' $'          permission-contents: write\n          permission-pull-requests: write' "$(mint backmerge-token | grep 'permission-')"
check 'tag token: contents write only' '          permission-contents: write' "$(mint tag-token | grep 'permission-')"
check 'every app token is for this repository only' 4 "$(grep -c 'repositories: ${{ github.event.repository.name }}' <<<"$adv")"
contains 'advance: dispatches and the refusal issue, read otherwise' $'    permissions:\n      contents: read\n      # Dispatches only: the native artifact build, Release Publish, the\n      # desktop release, the Docker images and the Homebrew tap.\n      actions: write\n      # The one issue a refused surfaces or back-merge step opens.\n      issues: write\n    env:' "$adv"
contains "advance: main's tools at github.sha" $'          ref: ${{ github.sha }}\n          path: tools' "$adv"
contains 'advance: the mentions check comes from main' '            .claude/scripts/release_mentions.py' "$adv"
contains 'advance: main checked out by the SHA it read' '          ref: ${{ steps.base.outputs.b }}' "$adv"
contains 'advance: B reaches the step through env' '          B: ${{ steps.base.outputs.b }}' "$adv"
check 'advance: no expression inside a run block' no \
  "$(awk '/^        run: \|/ {on = 1; next} on && /^      - / {on = 0} on && /\$\{\{/ {found = 1} END {print (found ? "yes" : "no")}' <<<"$adv")"
contains 'advance: surfaces with its own token' 'APP_TOKEN=$SURFACES_TOKEN bash tools/scripts/daily-release.sh surfaces "$VERSION"' "$adv"
contains 'advance: back-merge with its own token, on the checkout of B' 'APP_TOKEN=$BACKMERGE_TOKEN bash tools/scripts/daily-release.sh backmerge "$VERSION" main "$B"' "$adv"
contains 'advance: Homebrew with the workflow token only' 'bash tools/scripts/daily-release.sh homebrew "$VERSION"' "$adv"
contains 'the plan job passes homebrew on' 'cut | rollback | tag | publish | surfaces | homebrew | backmerge | rebackmerge)' "$(cat "$repo_root/scripts/release/daily-release-summary.sh")"
# The run titles the facts look for are the ones the surface workflows set.
dr=$(sed -n "s/^DESKTOP_RUN='\(.*\)'$/\1/p" "$SCRIPT")
dk=$(sed -n "s/^DOCKER_RUN='\(.*\)'$/\1/p" "$SCRIPT")
contains 'desktop-release.yml titles its run as the facts read it' "run-name: $dr \${{ inputs.tag }}\${{ (inputs.dry_run || !inputs.sign) && ' (rehearsal)' || '' }}" \
  "$(cat "$repo_root/.github/workflows/desktop-release.yml")"
contains 'publish-docker.yml titles its run as the facts read it' "run-name: $dk \${{ inputs.tag }}" \
  "$(cat "$repo_root/.github/workflows/publish-docker.yml")"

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
