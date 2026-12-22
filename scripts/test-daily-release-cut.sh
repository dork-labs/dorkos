#!/usr/bin/env bash
# shellcheck disable=SC2016 # the rows look for literal backticks and $VARS
# Fixture suite for the daily release's cut (DOR-5123 go-live): PREVIOUS from
# npm and its tag (G3, scripts/release/daily-release-previous.sh), RESUME in
# `decide`, the plan job's `plan` with the fallback Chromium check (G2), the
# cut job's `cut` in its order and its recovery (G1,
# scripts/release/daily-release-cut.sh), the step summary
# (scripts/release/daily-release-summary.sh), and their wiring in
# .github/workflows/daily-release.yml. Through a stubbed gh, npm and node that
# log every call and keep the refs they write. Needs bash, git and jq.
#
#   bash scripts/test-daily-release-cut.sh
set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SCRIPT=$repo_root/scripts/daily-release.sh
wf=$repo_root/.github/workflows/daily-release.yml
tmp=$(mktemp -d -t daily-release-cut.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
pass=0
fail=0
A=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
B=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
C=cccccccccccccccccccccccccccccccccccccccc
D=dddddddddddddddddddddddddddddddddddddddd

out=""
check() {
  if [ "$2" = "$3" ]; then pass=$((pass + 1)); else
    fail=$((fail + 1))
    printf 'FAIL  %s\n        expected: %s\n        actual:   %s\n' "$1" "$2" "$3" >&2
  fi
}
contains() {
  if [[ "$3" == *"$2"* ]]; then pass=$((pass + 1)); else
    fail=$((fail + 1))
    printf 'FAIL  %s\n        missing: %s\n' "$1" "$2" >&2
  fi
}
has() { grep -qF -- "$2" <<<"$1" && echo yes || echo no; }

# --- stubs. gh answers from $FX and keeps the refs it writes: a POST of a ref
# adds it to $FX/branches, a DELETE of release-commit/* empties $FX/rcrefs.
cat >"$tmp/gh" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$GH_LOG"
args=("$@")
filter=''
for ((i = 0; i < ${#args[@]}; i++)); do [ "${args[$i]}" = --jq ] && filter=${args[$((i + 1))]}; done
case "$1 $2" in
  "pr create") [ "${GH_FAIL:-}" = prcreate ] && exit 1; echo https://github.com/made-up/repo/pull/77; exit 0 ;;
  "pr merge") [ "${GH_FAIL:-}" = prmerge ] && exit 1; exit 0 ;;
esac
case "$*" in
  *"--method POST repos/"*"/git/refs "*)
    [ "${GH_FAIL:-}" = refpost ] && exit 1
    for a in "$@"; do case $a in ref=*) ref=${a#ref=} ;; sha=*) sha=${a#sha=} ;; esac; done
    jq -c --arg r "$ref" --arg s "$sha" '. + [{ref: $r, object: {sha: $s}}]' "$FX/branches" >"$FX/b.tmp" && mv "$FX/b.tmp" "$FX/branches"
    exit 0
    ;;
  *"--method DELETE repos/"*"/git/refs/heads/release-commit/"*) [ "${GH_FAIL:-}" = delete ] && exit 1; echo '[]' >"$FX/rcrefs"; exit 0 ;;
  *"--method"*) exit 1 ;;
  *"/contents/VERSION?ref=main"*) f=version ;;
  *"/contents/VERSION?ref="*) f=version_${2##*ref=} ;;
  *"/releases/latest"*) f=latest ;;
  *"/matching-refs/heads/release-commit/"*) f=rcrefs ;;
  *"/matching-refs/heads/release/v"*) f=branches ;;
  *"/matching-refs/tags/"*) f=tags ;;
  *"/git/ref/tags/v"*) f=tagref ;;
  *"/git/commits/"*) f=rcommit; [ -f "$FX/rcommit_${2##*/}" ] && f=rcommit_${2##*/} ;;
  *"/commits?sha="*"&path=VERSION&"*) f=versioncommits ;;
  *"/commits/"*) f=commit_${2##*/} ;;
  *"/compare/main...v"*) f=comparetag ;;
  *"/compare/main..."*) f=compare ;;
  *"/compare/"*"...main"*) f=onmain; c=${2##*/compare/} && [ -f "$FX/onmain_${c%%...*}" ] && f=onmain_${c%%...*} ;;
  *"/issues?"*) f=holds ;;
  *"/pulls?state=open&head="*) f=openprs ;;
  *"/pulls?state=all&base="*) f=releaseprs ;;
  *"/pulls?state=all&head="*) f=empty ;;
  *"/releases?"*) f=releases ;;
  *"/actions/workflows/"*) f=runs ;;
  *) exit 1 ;;
esac
[ -f "$FX/$f" ] || exit 1
[ -n "$filter" ] || { cat "$FX/$f"; exit 0; }
jq -rc "($filter
) | if . == null then \"\" else . end" "$FX/$f"
STUB
cat >"$tmp/npm" <<'STUB'
#!/usr/bin/env bash
printf 'npm %s\n' "$*" >>"$GH_LOG"
if [ "$*" = 'view dorkos dist-tags.latest' ]; then [ -f "$FX/npmlatest" ] && cat "$FX/npmlatest"; exit; fi
if [ "$*" = 'view dorkos versions --json' ]; then [ -f "$FX/npmversions" ] && cat "$FX/npmversions"; exit; fi
echo 'npm error code E404' >&2
exit 1
STUB
# node: release-commit.ts plans (PLAN_VERSION, PLAN_RC) or commits onto its
# --target, refusing one that exists as the real one does; chromium-age.ts
# prints CHROMIUM_OUT and exits CHROMIUM_RC.
cat >"$tmp/node" <<'STUB'
#!/usr/bin/env bash
printf 'node %s\n' "$*" >>"$GH_LOG"
case "$*" in
  *chromium-age.ts*) echo "${CHROMIUM_OUT:-chromium says ${CHROMIUM_RC:-0}}"; exit "${CHROMIUM_RC:-0}" ;;
  *deprecations-due.ts*) exit 0 ;; # scripts/test-deprecations-due.sh runs the real one
  *" --commit" | *" --commit "*)
    [ "${NODE_FAIL:-}" = commit ] && exit 1
    [ "$(jq length "$FX/rcrefs")" = 0 ] || { echo 'release-commit/v0.142.0 exists' >&2; exit 1; }
    t=$(sed -E 's/.* --target ([^ ]+) .*/\1/' <<<"$*")
    echo "[{\"ref\":\"refs/heads/$t\",\"object\":{\"sha\":\"$NODE_SHA\"}}]" >"$FX/rcrefs"
    echo "$NODE_SHA"
    ;;
  *) [ "${PLAN_RC:-0}" = 0 ] && echo "{\"version\":\"${PLAN_VERSION:-0.142.0}\"}"; exit "${PLAN_RC:-0}" ;;
esac
STUB
chmod +x "$tmp/gh" "$tmp/npm" "$tmp/node"
mkdir -p "$tmp/fx"
export GH="$tmp/gh" NPM="$tmp/npm" NODE="$tmp/node" GH_LOG="$tmp/log" REPO=made-up/repo FX=$tmp/fx \
  NOW=2026-12-01T15:00:00Z NODE_SHA=$C
unset GH_FAIL NODE_FAIL CHROMIUM_RC CHROMIUM_OUT PLAN_RC PLAN_VERSION ACTION BAD_VERSION DAILY_RELEASE_HOLD REHEARSE
b64() { printf '%s\n' "$1" | base64 | tr -d '\n'; }
# Nothing in flight: main and npm at 0.141.0; tag v0.141.0 at $D, the tip of
# release/v0.141.0, which made VERSION 0.141.0 (its one parent $A: 0.140.1).
fx() {
  rm -f "$tmp/fx"/*
  echo "{\"content\":\"$(b64 0.141.0)\"}" >"$tmp/fx/version"
  echo 0.141.0 >"$tmp/fx/npmlatest"
  echo '["0.140.1","0.141.0"]' >"$tmp/fx/npmversions"
  echo '[{"ref":"refs/tags/v0.140.1"},{"ref":"refs/tags/v0.141.0"},{"ref":"refs/tags/v0.99.0"}]' >"$tmp/fx/tags"
  echo "{\"object\":{\"type\":\"commit\",\"sha\":\"$D\"}}" >"$tmp/fx/tagref"
  echo "{\"parents\":[{\"sha\":\"$A\"}],\"message\":\"chore(release): v0.141.0\"}" >"$tmp/fx/rcommit"
  echo "{\"content\":\"$(b64 0.141.0)\"}" >"$tmp/fx/version_$D"
  echo "{\"content\":\"$(b64 0.140.1)\"}" >"$tmp/fx/version_$A"
  echo "[{\"ref\":\"refs/heads/release/v0.141.0\",\"object\":{\"sha\":\"$D\"}}]" >"$tmp/fx/branches"
  echo '[]' >"$tmp/fx/rcrefs"
  echo '[]' >"$tmp/fx/openprs"
  echo '[]' >"$tmp/fx/releaseprs"
  echo '[]' >"$tmp/fx/holds"
  echo '[]' >"$tmp/fx/empty"
  echo '[]' >"$tmp/fx/releases"
  echo '{"workflow_runs":[]}' >"$tmp/fx/runs"
}
facts() { # prints the decision
  : >"$GH_LOG"
  "$SCRIPT" facts >"$tmp/facts.json" 2>"$tmp/err"
  "$SCRIPT" decide "$tmp/facts.json"
}
why() { jq -r '.previousWhy // "none"' "$tmp/facts.json"; }

# --- G3: PREVIOUS is npm's latest, and only when its tag agrees ---
fx
check 'G3 agree: npm latest and its tag agree: cut' CUT "$(facts)"
check 'G3 agree: previous is npm latest, nothing refused' '0.141.0 none' "$(jq -r .previous "$tmp/facts.json") $(why)"
check "G3: GitHub's Latest release is never read" no "$(has "$(cat "$GH_LOG")" releases/latest)"
check 'G3: npm latest read once' 1 "$(grep -c '^npm view dorkos dist-tags.latest$' "$GH_LOG")"
check "G3: VERSION read at the tag's commit and at its parent" 'yes yes' \
  "$(has "$(cat "$GH_LOG")" "contents/VERSION?ref=$D") $(has "$(cat "$GH_LOG")" "contents/VERSION?ref=$A")"
check 'G3: facts makes no write call' no "$(grep -qE -- '--method|-X ' "$GH_LOG" && echo yes || echo no)"
for latest in '{"tag_name":"v0.141.0","draft":true}' '{"tag_name":"v0.140.0"}'; do
  fx
  echo "$latest" >"$tmp/fx/latest"
  check "G3: Latest is $latest: the cut goes on" CUT "$(facts)"
done
fx
check 'G3: no Latest release at all: the cut goes on' CUT "$(facts)"
fx
echo '[{"ref":"refs/tags/v0.140.1"}]' >"$tmp/fx/tags"
check 'G3 tag missing (npm ahead of the tags): refuse' "REFUSE npm's latest dorkos is 0.141.0, but there is no tag v0.141.0" "$(facts)"
fx
echo '[{"ref":"refs/tags/v0.141.0"},{"ref":"refs/tags/v0.142.0"}]' >"$tmp/fx/tags"
check 'G3 a tag newer than npm (the tags ahead of npm): refuse' "REFUSE npm's latest dorkos is 0.141.0, but tag v0.142.0 is newer" "$(facts)"
fx
echo "{\"content\":\"$(b64 0.141.0)\"}" >"$tmp/fx/version_$A"
echo '{"commit":{"message":"feat(x): something"},"files":[{"status":"modified","filename":"CHANGELOG.md"}]}' >"$tmp/fx/commit_$D"
check "G3 tag on the wrong commit (its parent already reads 0.141.0, and it is no re-cut): refuse" \
  "REFUSE tag v0.141.0 is at ${D:0:12}, which is not the commit that made VERSION read 0.141.0 nor a re-cut of it: its subject is not chore(release): v0.141.0" "$(facts)"
# A re-cut by hand (the 0.153.3 re-cut, #5710): $A made VERSION read 0.141.0
# (its one parent $B reads 0.140.1); other PRs landed; then $D, a second
# chore(release): v0.141.0 that only takes fragments into the changelog, and
# the tag on $D. VERSION reads 0.141.0 at $D and at its parent $C.
recut() {
  fx
  echo "{\"parents\":[{\"sha\":\"$C\"}],\"message\":\"chore(release): v0.141.0\"}" >"$tmp/fx/rcommit"
  echo "{\"content\":\"$(b64 0.141.0)\"}" >"$tmp/fx/version_$C"
  echo "{\"content\":\"$(b64 0.141.0)\"}" >"$tmp/fx/version_$A"
  echo "{\"content\":\"$(b64 0.140.1)\"}" >"$tmp/fx/version_$B"
  echo '[]' >"$tmp/fx/branches"
  jq -n '{commit: {message: "chore(release): v0.141.0 changelog takes in the changes since the first cut (#5710)\n\nbody"},
    files: [{status: "modified", filename: "CHANGELOG.md"}, {status: "modified", filename: "docs/changelog.mdx"},
      {status: "removed", filename: "changelog/unreleased/261215-084500-one-ranked-todo-list.md"}]}' >"$tmp/fx/commit_$D"
  echo '{"status":"ahead"}' >"$tmp/fx/onmain"
  echo "[{\"sha\":\"$A\"}]" >"$tmp/fx/versioncommits"
  echo "{\"parents\":[{\"sha\":\"$B\"}],\"message\":\"chore(release): v0.141.0 (#5688)\"}" >"$tmp/fx/rcommit_$A"
}
recut
check 'G3 re-cut by hand (0.153.3, #5710): a chore(release) on top that changes only the changelog: cut' CUT "$(facts)"
check 'G3 re-cut: nothing refused, and only GET calls' 'none no' "$(why) $(grep -qE -- '--method|-X ' "$GH_LOG" && echo yes || echo no)"
check 'G3 re-cut: the commit that made VERSION read 0.141.0 is checked' 'yes yes' \
  "$(has "$(cat "$GH_LOG")" "contents/VERSION?ref=$A") $(has "$(cat "$GH_LOG")" "contents/VERSION?ref=$B")"
recut_not="REFUSE tag v0.141.0 is at ${D:0:12}, which is not the commit that made VERSION read 0.141.0 nor a re-cut of it"
recut
jq '.commit.message = "fix(todos): one Inbox item per ended run (#5707)"' "$tmp/fx/commit_$D" >"$tmp/fx/x" && mv "$tmp/fx/x" "$tmp/fx/commit_$D"
check 'G3 re-cut: the tag on a commit that is not chore(release): refuse' \
  "$recut_not: its subject is not chore(release): v0.141.0" "$(facts)"
recut
jq '.commit.message = "chore(release): v0.141.00"' "$tmp/fx/commit_$D" >"$tmp/fx/x" && mv "$tmp/fx/x" "$tmp/fx/commit_$D"
check 'G3 re-cut: a subject naming another version: refuse' \
  "$recut_not: its subject is not chore(release): v0.141.0" "$(facts)"
recut
jq '.files += [{status: "modified", filename: "scripts/daily-release.sh"}]' "$tmp/fx/commit_$D" >"$tmp/fx/x" && mv "$tmp/fx/x" "$tmp/fx/commit_$D"
check 'G3 re-cut: a chore(release) that changes a file that is not the changelog: refuse' \
  "$recut_not: it changes scripts/daily-release.sh (modified), which is not a changelog file" "$(facts)"
for f in package.json VERSION apps/server/src/services/session/new-since/agent-release-notes.ts; do
  recut
  jq --arg f "$f" '.files += [{status: "modified", filename: $f}]' "$tmp/fx/commit_$D" >"$tmp/fx/x" && mv "$tmp/fx/x" "$tmp/fx/commit_$D"
  check "G3 re-cut: a re-cut changes no version file ($f): refuse" \
    "$recut_not: it changes $f (modified), which is not a changelog file" "$(facts)"
done
recut
jq '.files += [{status: "added", filename: "changelog/unreleased/new.md"}]' "$tmp/fx/commit_$D" >"$tmp/fx/x" && mv "$tmp/fx/x" "$tmp/fx/commit_$D"
check 'G3 re-cut: a fragment added, not removed: refuse' \
  "$recut_not: it changes changelog/unreleased/new.md (added), which is not a changelog file" "$(facts)"
recut
jq '.files = []' "$tmp/fx/commit_$D" >"$tmp/fx/x" && mv "$tmp/fx/x" "$tmp/fx/commit_$D"
check 'G3 re-cut: no files listed: refuse' "$recut_not: GitHub lists 0 files on it, so they cannot all be checked" "$(facts)"
recut
jq '.files = [range(300) | {status: "removed", filename: "changelog/unreleased/f\(.).md"}]' "$tmp/fx/commit_$D" >"$tmp/fx/x" && mv "$tmp/fx/x" "$tmp/fx/commit_$D"
check 'G3 re-cut: 300 files listed (the list may be cut): refuse' "$recut_not: GitHub lists 300 files on it, so they cannot all be checked" "$(facts)"
recut
echo "{\"parents\":[{\"sha\":\"$B\"}],\"message\":\"feat(x): set VERSION (#1)\"}" >"$tmp/fx/rcommit_$A"
check 'G3 re-cut: VERSION was last changed by a commit that is not chore(release): refuse' \
  "$recut_not: ${A:0:12}, the last commit before it to change VERSION, is not a chore(release): v0.141.0 commit with one parent" "$(facts)"
recut
echo "{\"content\":\"$(b64 0.141.0)\"}" >"$tmp/fx/version_$B"
check 'G3 re-cut: the first chore(release) did not make VERSION read 0.141.0: refuse' \
  "$recut_not: ${A:0:12}, the last commit before it to change VERSION, did not make it read 0.141.0 (VERSION there reads 0.141.0, and in its parent 0.141.0)" "$(facts)"
recut
echo "[{\"ref\":\"refs/heads/release/v0.141.0\",\"object\":{\"sha\":\"$B\"}}]" >"$tmp/fx/branches"
check 'G3 re-cut: the tip check still applies: refuse' \
  "REFUSE tag v0.141.0 is at ${D:0:12}, not at the tip of release/v0.141.0 (${B:0:12})" "$(facts)"
for st in diverged behind; do
  recut
  echo "{\"status\":\"$st\"}" >"$tmp/fx/onmain"
  check "G3 re-cut: the tag commit not on main (main is $st): refuse" \
    "$recut_not: it is not on main's history (main compared with it: $st)" "$(facts)"
done
recut
echo '{"status":"identical"}' >"$tmp/fx/onmain"
check 'G3 re-cut: the tag commit is main itself: cut' CUT "$(facts)"
recut
rm "$tmp/fx/onmain"
check 'G3 re-cut: whether the tag commit is on main unreadable: refuse' "REFUSE unreadable: whether tag v0.141.0's commit is on main" "$(facts)"
recut
check "G3 re-cut: main is compared with the tag's commit" yes "$(facts >/dev/null; has "$(cat "$GH_LOG")" "compare/$D...main")"
recut
rm "$tmp/fx/commit_$D"
check 'G3 re-cut: the commit unreadable: refuse' "REFUSE unreadable: tag v0.141.0's commit files" "$(facts)"
# The changelog files a re-cut may change are release files on main too.
for name in 'modified:CHANGELOG.md' 'modified:docs/changelog.mdx' 'modified:docs/changelog-archive.mdx' \
  "ARCHIVE_RE='^changelog/archive/CHANGELOG-v0\\.1\\.0-to-v[0-9]+\\.[0-9]+\\.[0-9]+\\.md\$'" \
  "FRAGMENT_RE='^changelog/unreleased/[A-Za-z0-9][A-Za-z0-9._-]*\\.md\$'"; do
  check "G3 re-cut: $name, in daily-release-previous.sh, is a release file in release-window-check.sh" 'yes yes' \
    "$(has "$(cat "$repo_root/scripts/release/daily-release-previous.sh")" "$name") $(has "$(cat "$repo_root/scripts/release-window-check.sh")" "$name")"
done
# Picks of main ABOVE the release commit (v0.159.0: release/* PRs merge
# rebase-only, so a pick after the cut lands on top and the tag goes on it).
# The tag and the tip of release/v0.141.0 at E, a pick of S1 on $D.
E=eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee
S1=1111111111111111111111111111111111111111
S2=2222222222222222222222222222222222222222
above() {
  fx
  echo "{\"object\":{\"type\":\"commit\",\"sha\":\"$E\"}}" >"$tmp/fx/tagref"
  echo "[{\"ref\":\"refs/heads/release/v0.141.0\",\"object\":{\"sha\":\"$E\"}}]" >"$tmp/fx/branches"
  echo "{\"parents\":[{\"sha\":\"$A\"}],\"message\":\"chore(release): v0.141.0\"}" >"$tmp/fx/rcommit_$D"
  jq -cn --arg d "$D" --arg s "$S1" '{parents: [{sha: $d}], message: "test(release-qa): a thing (#5991)\n\n(cherry picked from commit \($s))"}' >"$tmp/fx/rcommit_$E"
  echo "{\"content\":\"$(b64 0.141.0)\"}" >"$tmp/fx/version_$E"
  echo '{"status":"ahead"}' >"$tmp/fx/onmain_$S1"
}
above
check 'G3 a pick above the release commit: cut' CUT "$(facts)"
check 'G3 a pick above: nothing refused, VERSION read at the release commit and its parent' 'none yes yes no' \
  "$(why) $(has "$(cat "$GH_LOG")" "contents/VERSION?ref=$D") $(has "$(cat "$GH_LOG")" "contents/VERSION?ref=$A") $(has "$(cat "$GH_LOG")" "contents/VERSION?ref=$E")"
check 'G3 a pick above: its source is checked on main, GET only' 'yes no' \
  "$(has "$(cat "$GH_LOG")" "compare/$S1...main") $(grep -qE -- '--method|-X ' "$GH_LOG" && echo yes || echo no)"
above
F=ffffffffffffffffffffffffffffffffffffffff
echo "{\"object\":{\"type\":\"commit\",\"sha\":\"$F\"}}" >"$tmp/fx/tagref"
echo "[{\"ref\":\"refs/heads/release/v0.141.0\",\"object\":{\"sha\":\"$F\"}}]" >"$tmp/fx/branches"
jq -cn --arg e "$E" --arg s "$S2" '{parents: [{sha: $e}], message: "fix: b (#2)\n(cherry picked from commit \($s))"}' >"$tmp/fx/rcommit_$F"
echo '{"status":"identical"}' >"$tmp/fx/onmain_$S2"
check 'G3 two picks above the release commit: cut' 'CUT none' "$(facts) $(why)"
above
jq -cn --arg d "$D" '{parents: [{sha: $d}], message: "test(release-qa): a thing (#5991)"}' >"$tmp/fx/rcommit_$E"
echo '{"commit":{"message":"test(release-qa): a thing (#5991)"},"files":[{"status":"modified","filename":"scripts/release-qa/rows/rows.py"}]}' >"$tmp/fx/commit_$E"
check 'G3 a commit above with no pick line: it is the tag commit, checked as before: refuse' \
  "REFUSE tag v0.141.0 is at ${E:0:12}, which is not the commit that made VERSION read 0.141.0 nor a re-cut of it: its subject is not chore(release): v0.141.0" "$(facts)"
above
echo '{"status":"diverged"}' >"$tmp/fx/onmain_$S1"
check 'G3 a pick above whose source is not on main: refuse' \
  "REFUSE tag v0.141.0 is at ${E:0:12}: ${E:0:12} above the release commit is a cherry-pick of ${S1:0:12}, which is not on main" "$(facts)"
above
jq -cn --arg d "$D" --arg s "$S1" --arg t "$S2" '{parents: [{sha: $d}], message: "x\n(cherry picked from commit \($s))\n(cherry picked from commit \($t))"}' >"$tmp/fx/rcommit_$E"
check 'G3 a pick above with two pick lines: refuse' \
  "REFUSE tag v0.141.0 is at ${E:0:12}: ${E:0:12} above the release commit is not a cherry-pick of one main commit with one parent" "$(facts)"
above
rm -f "$tmp/fx/onmain_$S1" "$tmp/fx/onmain"
check "G3 a pick above: its source's compare unreadable: refuse" "REFUSE unreadable: tag v0.141.0's commit" "$(facts)"
above
echo "{\"content\":\"$(b64 0.141.0)\"}" >"$tmp/fx/version_$A"
echo '{"commit":{"message":"feat(x): something"},"files":[{"status":"modified","filename":"CHANGELOG.md"}]}' >"$tmp/fx/commit_$D"
check 'G3 a pick above a commit that did not make VERSION read 0.141.0: refuse, naming both' \
  "REFUSE tag v0.141.0 is at ${E:0:12}, on cherry-picks of main above ${D:0:12}, which is not the commit that made VERSION read 0.141.0 nor a re-cut of it: its subject is not chore(release): v0.141.0" "$(facts)"
fx
echo "{\"content\":\"$(b64 0.140.1)\"}" >"$tmp/fx/version_$D"
check 'G3 tag on the wrong commit (VERSION there is not 0.141.0): refuse' \
  "REFUSE tag v0.141.0 is at ${D:0:12}, which is not the commit that made VERSION read 0.141.0 (VERSION there reads 0.140.1, and in its parent 0.140.1)" "$(facts)"
fx
echo "{\"parents\":[{\"sha\":\"$A\"},{\"sha\":\"$B\"}],\"message\":\"chore(release): v0.141.0\"}" >"$tmp/fx/rcommit"
check 'G3 tag on a merge commit: refuse' "REFUSE tag v0.141.0 is at ${D:0:12}, which has 2 parents, not the one a release commit has" "$(facts)"
fx
echo "[{\"ref\":\"refs/heads/release/v0.141.0\",\"object\":{\"sha\":\"$B\"}}]" >"$tmp/fx/branches"
check 'G3 tag not at the tip of release/v0.141.0: refuse' \
  "REFUSE tag v0.141.0 is at ${D:0:12}, not at the tip of release/v0.141.0 (${B:0:12})" "$(facts)"
fx
echo "[{\"ref\":\"refs/heads/release/v0.140.1\",\"object\":{\"sha\":\"$B\"}}]" >"$tmp/fx/branches"
check 'G3 a release by hand (no release/v0.141.0): the tag at the commit that made VERSION is enough' CUT "$(facts)"
fx
echo "{\"object\":{\"type\":\"tag\",\"sha\":\"$B\"}}" >"$tmp/fx/tagref"
check 'G3 an annotated tag that cannot be peeled: unreadable, refuse' 'REFUSE unreadable: tag v0.141.0' "$(facts)"
fx
rm "$tmp/fx/npmlatest"
check 'G3 npm unreadable: refuse' 'REFUSE unreadable: npm latest' "$(facts)"
fx
echo 'latest' >"$tmp/fx/npmlatest"
check 'G3 npm latest not X.Y.Z: refuse' 'REFUSE unreadable: npm latest' "$(facts)"
fx
rm "$tmp/fx/version_$A"
check 'G3 VERSION unreadable: refuse' 'REFUSE unreadable: VERSION at tag v0.141.0' "$(facts)"
fx
echo "{\"content\":\"$(b64 0.142.0)\"}" >"$tmp/fx/version"
check 'G3 main ahead of npm, nothing in flight: wait (a release by hand)' \
  'WAIT main VERSION 0.142.0 is not v0.141.0, the latest dorkos on npm, and no release branch is in flight (a release by hand is in progress)' "$(facts)"
fx
echo '[{"tag_name":"v0.141.0","draft":true,"published_at":null,"assets":[{"name":"DorkOS-0.141.0-arm64.dmg"}]}]' >"$tmp/fx/releases"
check 'G3 a held desktop draft of PREVIOUS owes no Homebrew: the cut goes on' CUT "$(facts)"

# --- RESUME: release/v0.142.0 at a main commit with no release PR ---
fx_resume() { # <sha the branch is at> [<its merge base with main>]
  fx
  jq -c --arg s "$1" '. + [{ref: "refs/heads/release/v0.142.0", object: {sha: $s}}]' "$tmp/fx/branches" >"$tmp/fx/b" &&
    mv "$tmp/fx/b" "$tmp/fx/branches"
  echo "{\"merge_base_commit\":{\"sha\":\"${2:-$1}\"}}" >"$tmp/fx/compare"
}
fx_resume "$B"
check 'RESUME: the branch at a main commit, no release PR: resume at it' "RESUME 0.142.0 $B" "$(facts)"
check 'RESUME: PREVIOUS is read for it' '0.141.0 none' "$(jq -r .previous "$tmp/facts.json") $(why)"
check 'RESUME of an X.Y.0: no rollback read' 'null 0' "$(jq -c .rollback "$tmp/facts.json") $(grep -c versions "$GH_LOG")"
check 'RESUME: advance resumes too' "RESUME 0.142.0 $B" "$(ACTION=advance facts)"
check 'RESUME: a hold stops it' 'WAIT DAILY_RELEASE_HOLD is set: x' "$(DAILY_RELEASE_HOLD=x facts)"
echo '[{"number":77,"title":"Release hold: v0.141.0 was rolled back"}]' >"$tmp/fx/holds"
check 'RESUME: the release-hold issue stops it' 'WAIT the release-hold issue #77 is open: Release hold: v0.141.0 was rolled back' "$(facts)"
fx_resume "$B"
echo '[{"ref":"refs/tags/v0.141.0"},{"ref":"refs/tags/v0.141.1"}]' >"$tmp/fx/tags"
check 'RESUME: PREVIOUS refused refuses it' "REFUSE npm's latest dorkos is 0.141.0, but tag v0.141.1 is newer" "$(facts)"
fx_resume "$B" "$A"
check 'RESUME: never for a branch that is not at a main commit' \
  'WAIT release/v0.142.0 has no merged release PR and is not at a main commit (cut by hand?)' "$(facts)"
check 'RESUME: no npm latest read for it' 0 "$(grep -c 'dist-tags' "$GH_LOG")"
fx_resume "$B"
echo '[{"number":8,"state":"open","merged_at":null,"head":{"ref":"release-commit/v0.142.0","repo":{"full_name":"made-up/repo"}}}]' >"$tmp/fx/releaseprs"
check 'RESUME: never while the release PR is open' 'WAIT the release PR #8 for v0.142.0 is open' "$(facts)"

# --- DOR-5605: a rollback of 0.142.0 left release/v0.142.1 at P_prev with no PR ---
fx_rb() { # <sha of release/v0.142.1, or ''> <P_prev, where v0.141.0 was cut>
  fx
  echo "{\"content\":\"$(b64 0.142.0)\"}" >"$tmp/fx/version"
  echo 0.142.0 >"$tmp/fx/npmlatest"
  echo '["0.141.0","0.142.0"]' >"$tmp/fx/npmversions"
  echo '[{"ref":"refs/tags/v0.141.0"},{"ref":"refs/tags/v0.142.0"}]' >"$tmp/fx/tags"
  echo "{\"content\":\"$(b64 0.142.0)\"}" >"$tmp/fx/version_$D"
  echo "{\"content\":\"$(b64 0.141.0)\"}" >"$tmp/fx/version_$A"
  jq -nc --arg d "$D" --arg s "$1" '[{ref: "refs/heads/release/v0.142.0", object: {sha: $d}}]
    + if $s == "" then [] else [{ref: "refs/heads/release/v0.142.1", object: {sha: $s}}] end' >"$tmp/fx/branches"
  echo "{\"merge_base_commit\":{\"sha\":\"${1:-$2}\"}}" >"$tmp/fx/compare"
  echo "{\"merge_base_commit\":{\"sha\":\"$2\"},\"ahead_by\":1}" >"$tmp/fx/comparetag"
  echo '[{"number":77,"title":"Release hold: v0.142.0 was rolled back"}]' >"$tmp/fx/holds"
}
fx_rb "$B" "$B"
check 'DOR-5605: at P_prev, its own hold open: the rollback again' "ROLLBACK 0.142.0 0.141.0 $B" "$(facts)"
check 'DOR-5605: read as the rollback of 0.142.0, P_prev from tag v0.141.0' "0.142.0 0.141.0 $B 1 yes" \
  "$(jq -r '.rollback | "\(.bad) \(.prev) \(.pPrev) \(.aheadBy)"' "$tmp/facts.json") $(has "$(cat "$GH_LOG")" compare/main...v0.141.0)"
check 'DOR-5605: advance resumes it too' "ROLLBACK 0.142.0 0.141.0 $B" "$(ACTION=advance facts)"
check 'DOR-5605: DAILY_RELEASE_HOLD stops it' 'WAIT DAILY_RELEASE_HOLD is set: x' "$(DAILY_RELEASE_HOLD=x facts)"
echo "{\"content\":\"$(b64 0.141.0)\"}" >"$tmp/fx/version"
check 'DOR-5605: before v0.142.0 is back-merged (main reads 0.141.0) too' "ROLLBACK 0.142.0 0.141.0 $B" "$(facts)"
fx_rb "$C" "$B"
check 'DOR-5605: the rollback'"'"'s branch not at P_prev is refused, never a new P' \
  "REFUSE release/v0.142.1 is the rollback of v0.142.0, but the branch is not at the commit of v0.141.0 ($B) with v0.142.0 the newest on npm and v0.141.0 one commit on main; a rollback ships only that commit" "$(facts)"
check '... with advance too' "$(facts | cut -c1-6)" "$(ACTION=advance facts | cut -c1-6)"
echo '[]' >"$tmp/fx/holds"
check 'DOR-5605: and with no hold, it resumes as a cut' "RESUME 0.142.1 $C" "$(facts)"
fx_rb "$B" "$B"
echo "{\"merge_base_commit\":{\"sha\":\"$B\"},\"ahead_by\":2}" >"$tmp/fx/comparetag"
check 'DOR-5605: v0.141.0 not one commit on top of main: refused, never a new P' 'REFUSE release/v0.142.1 is the rollback of v0.142.0' "$(facts | cut -c1-51)"
fx_rb "$B" "$B"
echo '["0.141.0","0.142.0","0.143.0"]' >"$tmp/fx/npmversions"
check 'DOR-5605: 0.142.0 not the newest on npm: refused, never a new P' 'REFUSE release/v0.142.1 is the rollback of v0.142.0' "$(facts | cut -c1-51)"
fx_rb "$B" "$B"
rm "$tmp/fx/npmversions"
check 'DOR-5605: npm versions unreadable: refuse' 'REFUSE unreadable: npm versions' "$(facts)"
fx_rb "$B" "$B"
echo '[{"number":8,"state":"open","merged_at":null,"head":{"ref":"release-commit/v0.142.1","repo":{"full_name":"made-up/repo"}}}]' >"$tmp/fx/releaseprs"
check 'DOR-5605: its PR open: wait, no rollback read' 'WAIT the release PR #8 for v0.142.1 is open 0' "$(facts) $(grep -c versions "$GH_LOG")"

# --- G2: `plan`, then the fallback Chromium at P ---
g() { git -C "$tmp/p" -c user.name=t -c user.email=t@t -c commit.gpgsign=false -c tag.gpgsign=false "$@"; }
git init -q "$tmp/p"
echo 0.141.0 >"$tmp/p/VERSION"
g add VERSION && g commit -qm 'chore(release): v0.141.0' && g tag v0.141.0
echo x >"$tmp/p/x" && g add x && g commit -qm 'feat(x): x (#1)'
P=$(g rev-parse HEAD)
PIN="--pin-file $tmp/p/apps/server/src/services/session/local-browser/playwright-backend.ts"
plan() { # [<decision>]: the step outputs
  rm -rf "$tmp/out" && mkdir -p "$tmp/out"
  : >"$GH_LOG"
  DECISION=${1:-CUT} PREVIOUS=0.141.0 "$SCRIPT" plan "$tmp/p" "$P" "$tmp/out" 2>"$tmp/plan.stderr"
  echo "rc=$?"
}
check 'G2 exit 0: the cut goes on' $'previous=0.141.0\nexit=0\nversion=0.142.0\nrc=0' "$(CHROMIUM_RC=0 plan)"
check "G2: main's chromium-age.ts, on P's pin" "node $repo_root/scripts/release-checks/chromium-age.ts $PIN" \
  "$(grep chromium-age "$GH_LOG")"
check 'G2: after the plan' 'release-commit chromium-age' "$(grep -oE 'release-commit|chromium-age' "$GH_LOG" | paste -sd' ' -)"
# S1: exit 1 is "over the limit" only with chromium-age.ts's own `STOP. ` verdict first.
STOP='STOP. Fallback Chromium 150.0.1.1, stable is 158: 61 days behind (limit 60). Bump Playwright so the pin moves before releasing (DOR-3876).'
check 'G2 exit 1 with STOP. (over the limit): refused, exit 4' $'previous=0.141.0\nexit=4\nrc=0' "$(CHROMIUM_RC=1 CHROMIUM_OUT=$STOP plan)"
contains 'G2 exit 1 with STOP.: the reason' "chromium-age.ts exit 1: the fallback Chromium pinned at P is over the age limit, so no cut. $STOP" "$(cat "$tmp/out/plan.err")"
check 'S1 exit 1 without STOP. (a throw): refused, exit 6' $'previous=0.141.0\nexit=6\nrc=0' "$(CHROMIUM_RC=1 CHROMIUM_OUT='TypeError: x is not a function' plan)"
contains 'S1 exit 1 without STOP.: its own reason' 'chromium-age.ts exit 1 with no STOP. verdict: the Chromium age check failed, so no cut. TypeError: x' "$(cat "$tmp/out/plan.err")"
check 'S1 exit 1 with STOP. not first: exit 6' $'previous=0.141.0\nexit=6\nrc=0' "$(CHROMIUM_RC=1 CHROMIUM_OUT=$'Error: boom\n'"$STOP" plan)"
check 'S1 exit 0 with STOP. is still exit 0' $'previous=0.141.0\nexit=0\nversion=0.142.0\nrc=0' "$(CHROMIUM_RC=0 CHROMIUM_OUT=$STOP plan)"
check 'G2 exit 2 (could not measure): refused, exit 5' $'previous=0.141.0\nexit=5\nrc=0' "$(CHROMIUM_RC=2 plan)"
contains 'G2 exit 2: its own reason' "chromium-age.ts exit 2: the fallback Chromium's age at P could not be measured, so no cut. chromium says 2" "$(cat "$tmp/out/plan.err")"
check 'S1 exit 2 with STOP. first is still exit 5' $'previous=0.141.0\nexit=5\nrc=0' "$(CHROMIUM_RC=2 CHROMIUM_OUT=$STOP plan)"
check 'G2 any other exit fails closed: exit 5' $'previous=0.141.0\nexit=5\nrc=0' "$(CHROMIUM_RC=3 plan)"
check 'G2: no fragments, no Chromium read' $'previous=0.141.0\nexit=3\nrc=0 0' "$(PLAN_RC=3 plan) $(grep -c chromium-age "$GH_LOG")"
check 'RESUME: the plan comes to the in-flight version' $'previous=0.141.0\nexit=0\nversion=0.142.0\nrc=0' "$(plan "RESUME 0.142.0 $P")"
check 'RESUME: a plan for another version: refused, no Chromium read' $'previous=0.141.0\nexit=1\nrc=0 0' \
  "$(PLAN_VERSION=0.143.0 plan "RESUME 0.142.0 $P") $(grep -c chromium-age "$GH_LOG")"
contains 'RESUME: says why' 'release/v0.142.0 is at P, but P plans v0.143.0' "$(cat "$tmp/out/plan.err")"
check "ROLLBACK: previous is P's VERSION, the rollback passed on" $'rollback=0.142.0\nprevious=0.141.0\nexit=0\nversion=0.142.0\nrc=0 yes' \
  "$(plan "ROLLBACK 0.142.0 0.141.0 $P") $(has "$(cat "$GH_LOG")" '--json --rollback 0.142.0')"
"$SCRIPT" plan "$tmp/p" abc "$tmp/out" >/dev/null 2>&1
check 'plan: P must be a full SHA' 2 "$?"

# --- G1: `cut` writes the release commit, then release/v0.142.0 at P, then the PR ---
w() { # the writes, in order: commit, delete, branch, pr, arm
  awk '/ --commit( |$)/ {print "commit"} /--method DELETE/ {print "delete"} /--method POST .*git\/refs/ {print "branch"}
    /^pr create/ {print "pr"} /^pr merge/ {print "arm"}' "$GH_LOG" | paste -sd' ' -
}
run_cut() {
  : >"$GH_LOG"
  GH_TOKEN=app "$SCRIPT" cut "${V:-0.142.0}" "$P" 0.141.0 "$tmp/p" "$@" >"$tmp/cut.out" 2>"$tmp/cut.err"
  echo "$? $(w)"
}
branch() { jq -r --arg r "refs/heads/release/v${1:-0.142.0}" '[.[] | select(.ref == $r) | .object.sha] | first // "none"' "$tmp/fx/branches"; }
fx
check 'G1: the commit, then the branch, then the PR and auto-merge' '0 commit branch pr arm' "$(run_cut)"
check 'G1: the branch at P' yes "$(has "$(cat "$GH_LOG")" "--method POST repos/made-up/repo/git/refs -f ref=refs/heads/release/v0.142.0 -f sha=$P")"
check 'G1: the PR into release/v0.142.0, armed at the commit by rebase' 'yes yes' \
  "$(has "$(cat "$GH_LOG")" 'pr create --repo made-up/repo --base release/v0.142.0 --head release-commit/v0.142.0') $(has "$(cat "$GH_LOG")" "--auto --rebase --match-head-commit $C")"
check 'G1: the commit onto release-commit/v0.142.0 with P as its parent' yes \
  "$(has "$(cat "$GH_LOG")" "--target release-commit/v0.142.0 --parent $P --commit")"
fx
check 'G1 the commit fails: no branch, no PR' "2 commit none" "$(NODE_FAIL=commit run_cut) $(branch)"
fx
check 'G1 a stop after the commit, before the branch: no branch' "2 commit branch none" "$(GH_FAIL=refpost run_cut) $(branch)"
check 'G1 then the next run decides a cut' CUT "$(facts)"
check 'G1 and the re-run deletes the commit left behind, then cuts' "0 delete commit branch pr arm $P" "$(run_cut) $(branch)"
check 'G1 it deletes exactly release-commit/v0.142.0' yes \
  "$(has "$(cat "$GH_LOG")" '--method DELETE repos/made-up/repo/git/refs/heads/release-commit/v0.142.0')"
fx
echo "{\"merge_base_commit\":{\"sha\":\"$P\"}}" >"$tmp/fx/compare"
check 'G1 a stop after the branch, before the PR: the branch at P' "2 commit branch pr $P" "$(GH_FAIL=prcreate run_cut) $(branch)"
check 'G1 then the next run decides RESUME at P' "RESUME 0.142.0 $P" "$(facts)"
check 'G1 and the re-run keeps the branch, redoes the commit, opens the PR' '0 delete commit pr arm' "$(run_cut)"
fx_rb '' "$P"
check 'DOR-5605 a rollback by hand cuts v0.142.1 at P_prev' "ROLLBACK 0.142.0 0.141.0 $P" "$(ACTION=rollback BAD_VERSION=0.142.0 facts)"
check 'DOR-5605 it stops after its branch, before the PR' "2 commit branch pr $P" "$(V=0.142.1 GH_FAIL=prcreate run_cut 0.142.0) $(branch 0.142.1)"
check 'DOR-5605 the next daily run decides the rollback again' "ROLLBACK 0.142.0 0.141.0 $P" "$(facts)"
check 'DOR-5605 its plan is the rollback, at the in-flight version' $'rollback=0.142.0\nprevious=0.141.0\nexit=0\nversion=0.142.1\nrc=0' \
  "$(PLAN_VERSION=0.142.1 plan "ROLLBACK 0.142.0 0.141.0 $P")"
check 'DOR-5605 the re-run keeps the branch, redoes the commit with --rollback, opens the PR' '0 delete commit pr arm yes yes' \
  "$(V=0.142.1 run_cut 0.142.0) $(has "$(cat "$GH_LOG")" "--target release-commit/v0.142.1 --parent $P --commit --rollback 0.142.0") $(has "$(cat "$GH_LOG")" '--base release/v0.142.1 --head release-commit/v0.142.1')"
fx
echo "[{\"ref\":\"refs/heads/release/v0.142.0\",\"object\":{\"sha\":\"$B\"}}]" >"$tmp/fx/branches"
check 'G1 release/v0.142.0 somewhere else than P: no write' '2 ' "$(run_cut)"
contains 'G1 and says where it is' "release/v0.142.0 is at ${B:0:12}, not at P" "$(cat "$tmp/cut.err")"
fx
echo "[{\"ref\":\"refs/heads/release-commit/v0.142.0\",\"object\":{\"sha\":\"$B\"}}]" >"$tmp/fx/rcrefs"
echo '[{"number":5}]' >"$tmp/fx/openprs"
check 'G1 a left-behind release-commit/v0.142.0 with an open PR: no delete, no write' '2 ' "$(run_cut)"
check 'G1 the open-PR lookup is this owner'"'"'s release-commit branch' yes \
  "$(has "$(cat "$GH_LOG")" 'pulls?state=open&head=made-up:release-commit/v0.142.0&per_page=100')"
fx
check 'G1 a rollback passes --rollback to the commit' "0 yes" "$(run_cut 0.142.0 | awk '{print $1}') $(has "$(cat "$GH_LOG")" '--commit --rollback 0.142.0')"
fx
: >"$GH_LOG"
"$SCRIPT" cut 0.142.0 "$P" 0.141.0 "$tmp/p" >/dev/null 2>&1
check 'G1 no GH_TOKEN: exit 2, no call' '2 0' "$? $(grep -c . "$GH_LOG")"
for bad in "v0.142.0 $P 0.141.0 $tmp/p" "0.142.0 abc 0.141.0 $tmp/p" "0.142.0 $P 0.141.0 $tmp/p v0.142.0"; do
  # shellcheck disable=SC2086 # the words are the arguments
  GH_TOKEN=app "$SCRIPT" cut $bad >/dev/null 2>&1
  check "G1 usage: cut $bad" 2 "$?"
done
# --- a manual release's dispatch (Security Q7): version to the commit, the record ---
fx
check 'Q7 a dispatched version goes to the release commit' "0 commit branch pr arm yes" \
  "$(IN_VERSION=0.142.0 run_cut) $(has "$(cat "$GH_LOG")" '--commit --version 0.142.0')"
fx
check 'Q7 no dispatched version: no --version (the plan picks it)' "0 no" "$(run_cut | cut -d' ' -f1) $(has "$(cat "$GH_LOG")" '--version')"
fx
check 'Q7 a dispatched version that is not the planned one: no write' '2 ' "$(IN_VERSION=0.143.0 run_cut)"
fx
check 'Q7 a dispatched version on a rollback: no write' '2 ' "$(IN_VERSION=0.142.0 run_cut 0.141.0)"
fx
check 'Q7 a dispatched p that is not P: no write' '2 ' "$(IN_P=$B run_cut)"
fx
echo "{\"merge_base_commit\":{\"sha\":\"$P\"}}" >"$tmp/fx/compare"
echo "[{\"ref\":\"refs/heads/release/v0.142.0\",\"object\":{\"sha\":\"$P\"}}]" >"$tmp/fx/branches"
check 'Q7 a dispatched version on a resumed cut: no write' '2 ' "$(IN_VERSION=0.142.0 run_cut)"
contains 'Q7 and says so' 'release/v0.142.0 is being resumed; a dispatch'"'"'s version and p are not applied to it.' "$(cat "$tmp/cut.err")"
check 'Q7 a dispatched p on a resumed cut, even P itself: no write' '2 ' "$(IN_P=$P run_cut)"
check 'Q7 a resumed cut writes no cut record of its own' '0 no' \
  "$(CUT_RECORD=$tmp/rec.json run_cut | cut -d' ' -f1) $([ -e "$tmp/rec.json" ] && echo yes || echo no)"
fx
rec=$(ACTOR=alice TRIGGERING_ACTOR=bob GITHUB_EVENT_NAME=workflow_dispatch GITHUB_RUN_ID=77 IN_VERSION=0.142.0 IN_P=$P IN_CONFIRM=true \
  CUT_RECORD=$tmp/rec.json run_cut >/dev/null; jq -c . "$tmp/rec.json"; [ -e "$tmp/rec.json.tmp" ] && echo 1 || echo 0)
check 'Q7 a new cut records the dispatcher, who re-ran it and the inputs, with no temp file left' \
  "{\"event\":\"workflow_dispatch\",\"actor\":\"alice\",\"triggering_actor\":\"bob\",\"version\":\"0.142.0\",\"p\":\"$P\",\"run\":\"77\",\"inputs\":{\"version\":\"0.142.0\",\"p\":\"$P\",\"confirm\":true}}"$'\n0' "$rec"
fx
rm -f "$tmp/rec.json"
rec=$(ACTOR=x TRIGGERING_ACTOR='a b' GITHUB_EVENT_NAME=schedule GITHUB_RUN_ID=78 CUT_RECORD=$tmp/rec.json run_cut >/dev/null
  jq -c '[.event, .inputs.version, .inputs.p, .inputs.confirm, .triggering_actor]' "$tmp/rec.json")
check 'Q7 a scheduled cut records no inputs, and a malformed triggering actor as none' '["schedule","","",false,""]' "$rec"
fx
rm -f "$tmp/rec.json"
CUT_RECORD=$tmp/rec.json NODE_FAIL=commit run_cut >/dev/null
check 'Q7 the record is written before the first write, so a cut that stops still has it' yes "$([ -s "$tmp/rec.json" ] && echo yes || echo no)"
check 'Q7 plan: a dispatched version goes to the dry run on a CUT' yes \
  "$(IN_VERSION=0.142.0 plan >/dev/null; has "$(cat "$GH_LOG")" '--json --version 0.142.0')"
check 'Q7 plan: a dispatched version with any other decision stops it' 2 \
  "$(IN_VERSION=0.142.0 DECISION="RESUME 0.142.0 $P" PREVIOUS=0.141.0 "$SCRIPT" plan "$tmp/p" "$P" "$tmp/out" >/dev/null 2>&1; echo $?)"

# The order, as written: the commit before the branch, the branch before the PR.
LIB=$repo_root/scripts/release/daily-release-cut.sh
at() { grep -nF -- "$1" "$LIB" | head -1 | cut -d: -f1; }
check 'G1 in the script: commit, then branch, then PR' yes \
  "$([ "$(at '--commit ${rollback')" -lt "$(at 'refs/heads/release/v$v')" ] && [ "$(at 'refs/heads/release/v$v')" -lt "$(at 'pr create')" ] && echo yes || echo no)"

# --- the workflow ---
job() { awk -v j="  $1:" '$0 == j {on = 1; print; next} on && /^  [A-Za-z0-9_-]+:$/ {exit} on' "$wf"; }
plan_job=$(job plan)
cut_job=$(job cut)
contains 'G2: the plan job checks out main'"'"'s chromium-age.ts' '            scripts/release-checks/chromium-age.ts' "$plan_job"
contains 'G2: the plan step plans and checks the Chromium' 'bash tools/scripts/daily-release.sh plan p "$P" "$RUNNER_TEMP" >>"$GITHUB_OUTPUT"' "$plan_job"
contains 'G2: the plan job permissions are unchanged, all read' $'    permissions:\n      contents: read\n      actions: read\n      checks: read\n      pull-requests: read\n      # The hold: open issues labelled release-hold.\n      issues: read\n      # release-gate.sh rule 4: Security\'s statuses on each merge.\n      statuses: read\n    outputs:' "$plan_job"
contains 'RESUME: the pick step runs for it' "startsWith(steps.decide.outputs.decision, 'RESUME ')" "$plan_job"
contains 'RESUME: the gate must still ship P' 'pick=$(bash tools/scripts/daily-release.sh pin "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}")' "$plan_job"
contains 'RESUME: the cut job takes it' "<<<\"\${DECISION%% *}\" | sed 's/^resume\$/cut/')" "$(cat "$repo_root/scripts/release/daily-release-summary.sh")"
contains 'G1: the cut job runs the cut script' '          bash tools/scripts/daily-release.sh cut "$VERSION" "$P" "$PREVIOUS" p ${ROLLBACK:+"$ROLLBACK"}' "$cut_job"
check 'G1: the cut job writes no ref itself' 0 "$(grep -cE -- '--method|pr create|release-commit\.ts' <<<"$cut_job")"
contains 'G1: the cut job permissions are unchanged' $'    permissions:\n      contents: read\n    env:' "$cut_job"
contains 'G1: its token is contents and pull requests, this repository' $'          repositories: ${{ github.event.repository.name }}\n          permission-contents: write\n          permission-pull-requests: write' "$cut_job"

# --- the step summary (moved from scripts/test-daily-release.sh) ---
s() {
  jq -n --arg p "P $A" '{live: false, decision: "CUT", pick: $p, planExit: 0, planError: "",
    plan: {version: "0.142.0", previous: "0.141.0", bump: "minor", bumpReason: "x.md adds something",
      breaking: false, subject: "chore(release): v0.142.0", fragments: ["x.md"],
      files: [{path: "VERSION", status: "modified"}], unfragmentedCommits: []}}' | jq "${1:-.}" >"$tmp/s.json"
  out=$("$SCRIPT" summary "$tmp/s.json" 2>&1)
}
s
contains 'dry run is said first' '## Daily release (DRY RUN: nothing was written)' "$out"
contains 'the decision names the version' 'Decision: **cut v0.142.0**.' "$out"
contains 'P in full' "| Release point P | \`$A\` |" "$out"
contains 'the bump and its reason' '| Version | 0.141.0 → 0.142.0 (minor: x.md adds something) |' "$out"
contains 'G1: the release commit first' '1. Commit `chore(release): v0.142.0` on `release-commit/v0.142.0`' "$out"
contains 'G1: only then the branch it would cut' '2. Only then create branch `release/v0.142.0` at P.' "$out"
contains 'the release PR' '3. Open the release PR `release-commit/v0.142.0` → `release/v0.142.0`' "$out"
contains 'the tag and artifact dispatch' '4. Once it merges: tag `v0.142.0` at the tip and dispatch `browser-native-release-artifact.yml --ref v0.142.0`.' "$out"
contains 'the publish dispatch with its inputs' "\`version=0.142.0\`, \`expected_sha=<the merged tip>\`, \`mode=routine\`, \`base=$A\`" "$out"
contains 'how to go live' 'Writes are off until the repository variable `DAILY_RELEASE_LIVE` is `on`' "$out"
check 'no unfragmented list when there are none' no "$(grep -qF 'Commits with no fragment' <<<"$out" && echo yes || echo no)"
s '.plan.unfragmentedCommits = [{sha: "eeeeeeeeeeeeeeee", subject: "feat(z): z (#3)"}] | .plan.breaking = true'
contains 'unfragmented commits are listed' '- `eeeeeeeeeeee` feat(z): z (#3)' "$out"
contains 'breaking ships as a flagged minor' '| Breaking | yes, shipped as a flagged 0.x minor |' "$out"
s '.live = true'
contains 'live says so' '## Daily release (LIVE)' "$out"
contains 'live says what it does now' '### What it does now' "$out"
check 'live has no dry-run footer' no "$(grep -qF 'Writes are off' <<<"$out" && echo yes || echo no)"
s '.pick = "NONE no main commit of the last 48 h has a green full run" | .plan = null | .planExit = null'
contains 'no pick: no release, with why' 'Decision: **no release today**. no main commit of the last 48 h has a green full run.' "$out"
s '.plan = null | .planExit = 3'
contains 'no fragments: no release' "Decision: **no release today**. P \`$A\` has no new changelog fragments." "$out"
s '.plan = null | .planExit = 1 | .planError = "fragment x.md has no category"'
contains 'a refused release commit says why' 'was refused: fragment x.md has no category' "$out"
s '.decision = "TAG 0.142.0" | .pick = "" | .plan = null'
contains 'tag step' 'Decision: **tag v0.142.0** at the merged release PR tip' "$out"
s '.decision = "PUBLISH 0.142.0" | .pick = "" | .plan = null'
contains 'publish step names the dispatch' 'dispatch `release-publish.yml` on main with `version=0.142.0`' "$out"
s '.decision = "WAIT DAILY_RELEASE_HOLD is set: x" | .pick = "" | .plan = null'
contains 'wait says why' 'Decision: **wait**. DAILY_RELEASE_HOLD is set: x' "$out"
rb='.decision = "ROLLBACK 0.142.0 0.141.0 '"$A"'" | .plan.version = "0.142.1" | .plan.previous = "0.140.0"
  | .plan.bump = "override" | .plan.bumpReason = "rolls back 0.142.0" | .plan.subject = "chore(release): v0.142.1"'
s "$rb"
contains 'rollback dry run says nothing was written' '## Daily release (DRY RUN: nothing was written)' "$out"
contains 'rollback decision names both versions and the rollback line' \
  'Decision: **roll back v0.142.0**: cut v0.142.1 at P, the commit v0.141.0 was cut at, with the notes of v0.141.0 under `Rolled back 0.142.0.`.' "$out"
contains 'rollback P is P_prev' "| Release point P | \`$A\` |" "$out"
contains 'rollback opens the hold first' '1. Open an issue labelled `release-hold` (unless one is open): no daily cut runs while it is open.' "$out"
contains 'then the same cut path, keeping a branch a stopped rollback left' \
  '3. Only then create branch `release/v0.142.1` at P, unless a rollback that stopped before its PR left it there.' "$out"
contains 'and the same publish, based on P_prev' "\`version=0.142.1\`, \`expected_sha=<the merged tip>\`, \`mode=routine\`, \`base=$A\`" "$out"
contains 'rollback dry run: how to go live' 'Writes are off until the repository variable `DAILY_RELEASE_LIVE` is `on`' "$out"
s "$rb"' | .pick = "NONE the gate refuses aaaaaaaaaaaa: x" | .plan = null | .planExit = null'
contains 'gate refuses P_prev: no rollback, with why' 'Decision: **no rollback**. the gate refuses aaaaaaaaaaaa: x.' "$out"
s "$rb"' | .plan = null | .planExit = 1 | .planError = "--rollback 0.142.0 is not newer"'
contains 'a refused rollback commit says why' 'Decision: **no rollback**. The release commit for P' "$out"
s '.decision = "REFUSE 0.141.0 is not the newest published version (npm has 0.142.0); only the newest can be rolled back" | .pick = "" | .plan = null'
contains 'a refused rollback says why' 'Decision: **refuse**. 0.141.0 is not the newest published version' "$out"
s '.decision = "WAIT the release-hold issue #77 is open: x" | .pick = "" | .plan = null'
contains 'a held cut says which issue' 'Decision: **wait**. the release-hold issue #77 is open: x' "$out"

s ".decision = \"RESUME 0.142.0 $A\""
contains 'RESUME: the summary says what it does' 'Decision: **resume v0.142.0**: `release/v0.142.0` is at P with no release PR' "$out"
check 'RESUME: no branch to create' no "$(has "$out" 'create branch')"
contains 'RESUME: the PR second' '2. Open the release PR' "$out"
s '.plan = null | .planExit = 4 | .planError = "chromium-age.ts exit 1: x"'
contains 'G2 exit 1 in the summary' "Decision: **no release today**. The fallback Chromium at P \`$A\` is over its age limit (DOR-3876): chromium-age.ts exit 1: x" "$out"
s '.plan = null | .planExit = 5 | .planError = "chromium-age.ts exit 2: y"'
contains 'G2 exit 2 in the summary, its own reason' 'could not be measured, and a check that cannot measure never passes (DOR-3876): chromium-age.ts exit 2: y' "$out"
s '.plan = null | .planExit = 6 | .planError = "chromium-age.ts exit 1 with no STOP. verdict: z"'
contains 'S1 a failed check in the summary, its own reason' "Decision: **no release today**. The Chromium age check failed for P \`$A\`, with no over-the-limit verdict, and a check that fails never passes (DOR-3876): chromium-age.ts exit 1 with no STOP. verdict: z" "$out"
check 'S1 a failed check is not called over the limit' no "$(has "$out" 'over its age limit')"

echo nope >"$tmp/s.json"
"$SCRIPT" summary "$tmp/s.json" >/dev/null 2>&1
check 'unreadable state: exit 2' 2 "$?"

echo "daily-release cut fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
