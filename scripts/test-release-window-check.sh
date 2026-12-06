#!/usr/bin/env bash
# Fixture suite for scripts/release-window-check.sh: freezes and releases as a
# required check. Releases never hold main: an ordinary PR passes whatever npm
# says, and only MERGE_FREEZE (an emergency brake) stops it. A stubbed `gh` and `curl` (GH=..., CURL=...) answer every read
# and log it, so nothing reaches GitHub or npm. Needs bash, git and jq.
#
#   bash scripts/test-release-window-check.sh
set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SCRIPT=$repo_root/scripts/release-window-check.sh
tmp=$(mktemp -d -t release-window-test.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
pass=0
fail=0

# gh stub:
#   FAKE_FILES      the PR's files, one per line (served as "modified" @tsv)
#   pulls/<n>       a person's PR from release/v1.3.0 at head $P, its
#                   changed_files the count of FAKE_FILES (a hand release, which
#                   rule 2 takes only when RELEASE_HAND_PR names it at $P; the
#                   back-merge proof is scripts/test-release-window-backmerge.sh);
#                   with --jq .state, FAKE_PR_STATE (default open)
#   FAKE_VERSION    VERSION at any ref; FAKE_VERSION_<ref> overrides per ref
#                   (refs here are `main` or the fake SHAs below), as VERSION's
#                   entry in git/trees/<ref> and its bytes in git/blobs/<sha>
#   compare         <base>...$P answers the merge base $M; any other the
#                   merge group's total_commits, FAKE_COMMITS
#   rules, commits  main's merge queue groups ALLGREEN; the group head is #12's
#                   squash commit on $B
#   FAKE_FAIL       files|version|compare fails that read
# curl stub: FAKE_NPM is a space-separated list of published versions;
#   FAKE_NPM_CODE forces an HTTP code (e.g. 503).
cat >"$tmp/gh" <<'EOF'
#!/usr/bin/env bash
printf 'gh %s\n' "$*" >>"$GH_LOG"
[ "$1" = api ] || { echo "stub gh: unexpected $*" >&2; exit 1; }
url=''
for a in "$@"; do case $a in repos/*) url=$a ;; esac; done
case "$url" in
  *"/files"*)
    [ "${FAKE_FAIL:-}" = files ] && exit 1
    printf '%s\n' "${FAKE_FILES:-src/a.ts}" | awk '{ print "modified\t" $0 "\t" }'
    ;;
  *"/pulls/"*)
    case " $* " in *" .state "*) echo "${FAKE_PR_STATE:-open}"; exit 0 ;; esac
    printf 'dorian\tUser\tmade-up/repo\trelease/v1.3.0\t%s\t%s\n' "$P" \
      "$(printf '%s\n' "${FAKE_FILES:-src/a.ts}" | wc -l | tr -d ' ')"
    ;;
  *"/git/blobs/"*) # the VERSION text whose blob this is
    [ "${FAKE_FAIL:-}" = version ] && exit 1
    for v in "${FAKE_VERSION:-1.2.3}" $(env | sed -n 's/^FAKE_VERSION_[^=]*=//p'); do
      [ "$(git hash-object --stdin <<<"$v")" != "${url##*/}" ] || { printf '%s\n' "$v"; exit 0; }
    done
    exit 1
    ;;
  *"/git/trees/"*)
    [ "${FAKE_FAIL:-}" = version ] && exit 1
    ref=${url##*/}
    var="FAKE_VERSION_$ref"
    printf 'VERSION\t100644\tblob\t%s\n' "$(git hash-object --stdin <<<"${!var:-${FAKE_VERSION:-1.2.3}}")"
    ;;
  *"/rules/branches/"*) echo ALLGREEN ;;
  *"/commits/"*) jq -n --arg p "$B" '{parents: [{sha: $p}], commit: {message: "feat: a (#12)"}, files: []}' ;;
  *"/compare/"*"...$P")
    [ "${FAKE_FAIL:-}" = compare ] && exit 1
    echo "$M"
    ;;
  *"/compare/"*)
    [ "${FAKE_FAIL:-}" = compare ] && exit 1
    echo "${FAKE_COMMITS:-1}"
    ;;
  *) echo "stub gh: unexpected $*" >&2; exit 1 ;;
esac
EOF
cat >"$tmp/curl" <<'EOF'
#!/usr/bin/env bash
printf 'curl %s\n' "$*" >>"$GH_LOG"
url=${*: -1}
ver=${url##*/}
if [ -n "${FAKE_NPM_CODE:-}" ]; then printf '%s' "$FAKE_NPM_CODE"; exit 0; fi
case " ${FAKE_NPM-1.2.3} " in *" $ver "*) printf 200 ;; *) printf 404 ;; esac
EOF
chmod +x "$tmp/gh" "$tmp/curl"
B=1111111111111111111111111111111111111111 # a merge group's base
H=2222222222222222222222222222222222222222 # a merge group's head
P=3333333333333333333333333333333333333333 # the PR's head
M=4444444444444444444444444444444444444444 # the PR's merge base
export GH="$tmp/gh" CURL="$tmp/curl" GH_LOG="$tmp/gh.log" REPO=made-up/repo MERGE_FREEZE='' RELEASE_HAND_PR='' P M B
export PR_BASE_REF=main PR_AUTHOR=dorian PR_AUTHOR_TYPE=User PR_HEAD_REPO=made-up/repo PR_HEAD_REF=release/v1.3.0
export PR_HEAD_SHA=$P
# release: VERSION at the PR head (pr mode) or the group head is 1.3.0, so the
# PR changes VERSION; with neither, VERSION is the same at both ends.
release() { export "FAKE_VERSION_$P=1.3.0" "FAKE_VERSION_$H=1.3.0"; }
unrelease() { unset "FAKE_VERSION_$P" "FAKE_VERSION_$H"; }

out=""
rc=0
run() {
  : >"$GH_LOG"
  out=$("$SCRIPT" "$@" 2>&1)
  rc=$?
}
check() { # name, expected, actual
  if [ "$2" = "$3" ]; then
    pass=$((pass + 1))
  else
    fail=$((fail + 1))
    printf 'FAIL  %s\n        expected: %s\n        actual:   %s\n        output:   %s\n' \
      "$1" "$2" "$3" "$out" >&2
  fi
}
has() { grep -qF -- "$2" <<<"$1" && echo yes || echo no; }

# --- pr mode ---
run pr 12
check 'an ordinary PR passes' 0 "$rc"
check 'it does not read main'\''s VERSION' no "$(has "$(cat "$GH_LOG")" 'git/trees/main ')"
check 'it does not ask npm' no "$(has "$(cat "$GH_LOG")" 'registry.npmjs.org')"

FAKE_VERSION=1.3.0 FAKE_NPM=1.2.3 run pr 12
check 'main ahead of npm (a release being cut) holds no ordinary PR' 0 "$rc"
check 'it says the PR may merge' yes "$(has "$out" 'may merge (no freeze')"
FAKE_NPM_CODE=503 run pr 12
check 'an npm outage holds no ordinary PR' 0 "$rc"

release
FAKE_FILES=$'VERSION\nCHANGELOG.md' FAKE_NPM=1.2.3 run pr 12
check 'a hand release RELEASE_HAND_PR does not name fails (rule 2)' 1 "$rc"
check 'it says RELEASE_HAND_PR must name it at its head' yes "$(has "$out" "needs RELEASE_HAND_PR to be '12@<its head sha>'")"
check 'it reads VERSION'"'"'s tree entry at the merge base and the head' yesyes \
  "$(has "$(cat "$GH_LOG")" "git/trees/$M")$(has "$(cat "$GH_LOG")" "git/trees/$P")"
MERGE_FREEZE='12 release 1.3.0' FAKE_FILES=$'VERSION\nCHANGELOG.md' FAKE_NPM=1.2.3 run pr 12
check 'a hand release MERGE_FREEZE names fails (the freeze passes no release)' 1 "$rc"
check 'and says RELEASE_HAND_PR must name it' yes "$(has "$out" 'needs RELEASE_HAND_PR')"
RELEASE_HAND_PR="12@$P" FAKE_FILES=$'VERSION\nCHANGELOG.md' FAKE_NPM=1.2.3 run pr 12
check 'a hand release RELEASE_HAND_PR names at its head passes on the PR' 0 "$rc"
check 'it prints a notice naming the PR and head' yes \
  "$(has "$out" '::notice title=release-window::#12 passed rule 2 as a hand release RELEASE_HAND_PR names at 333333333333.')"
check 'it asks npm nothing' no "$(has "$(cat "$GH_LOG")" 'registry.npmjs.org')"
RELEASE_HAND_PR="  12@$P  " FAKE_FILES=$'VERSION\nCHANGELOG.md' run pr 12
check 'surrounding spaces are trimmed' 0 "$rc"
RELEASE_HAND_PR="12@$H" FAKE_FILES=$'VERSION\nCHANGELOG.md' run pr 12
check 'RELEASE_HAND_PR naming another head fails' 1 "$rc"
check 'it says RELEASE_HAND_PR must name this head' yes "$(has "$out" "needs RELEASE_HAND_PR to be '12@<its head sha>'")"
RELEASE_HAND_PR="13@$P" FAKE_FILES=$'VERSION\nCHANGELOG.md' run pr 12
check 'RELEASE_HAND_PR naming another PR fails' 1 "$rc"
check 'it says RELEASE_HAND_PR must name this PR' yes "$(has "$out" "needs RELEASE_HAND_PR to be '12@<its head sha>'")"
check 'and warns about nothing while #13 is open' no "$(has "$out" '::warning')"
FAKE_PR_STATE=closed RELEASE_HAND_PR="13@$P" run pr 12
check 'a release it does not name still fails' 1 "$rc"
check 'and warns that #13 is closed, to clear it' yes "$(has "$out" 'RELEASE_HAND_PR names #13, which is closed')"
for bad in 12 "#12@$P" "12@${P:0:12}" "12 @$P" "12@$P x" "012@$P" "12@$(tr 3 A <<<"$P")"; do
  RELEASE_HAND_PR=$bad FAKE_FILES=$'VERSION\nCHANGELOG.md' run pr 12
  check "a malformed RELEASE_HAND_PR ('$bad') counts as unset" 1 "$rc"
  check "and warns that it is malformed ('$bad')" yes "$(has "$out" 'is not '"'"'<pr>@<head sha>'"'"'')"
done
RELEASE_HAND_PR="12@$P" FAKE_FILES=$'VERSION\nsrc/a.ts' run pr 12
check 'a hand release that changes a non-release file fails' 1 "$rc"
check 'it names the file' yes "$(has "$out" 'changes src/a.ts (modified), which is not a release file')"
check 'and leaves no notice' no "$(has "$out" '::notice')"
PR_HEAD_REPO=someone/fork RELEASE_HAND_PR="12@$P" FAKE_FILES=$'VERSION\nCHANGELOG.md' run pr 12
check 'a hand release from a fork fails' 1 "$rc"
check 'it says the head must be in this repository' yes "$(has "$out" "a hand release's head is in made-up/repo")"
RELEASE_HAND_PR="12@$P"$'\n'"13@$P" FAKE_FILES=$'VERSION\nCHANGELOG.md' run pr 12
check 'a value of several lines counts as unset' 1 "$rc"
check 'and warns that it is malformed' yes "$(has "$out" 'is not '"'"'<pr>@<head sha>'"'"'')"
MERGE_FREEZE='- incident' RELEASE_HAND_PR="12@$P" FAKE_FILES=$'VERSION\nCHANGELOG.md' run pr 12
check 'a freeze stops a named hand release too' 1 "$rc"
FAKE_FAIL=files run pr 12
check 'an unreadable file list is exit 2' 2 "$rc"
unrelease
FAKE_PR_STATE=closed RELEASE_HAND_PR="12@$P" run pr 14
check 'an ordinary PR passes while RELEASE_HAND_PR is stale' 0 "$rc"
check 'and warns that #12 is closed' yes "$(has "$out" 'RELEASE_HAND_PR names #12, which is closed')"
FAKE_FILES=VERSION run pr 12
check 'a list naming VERSION is no release while VERSION is the same' 0 "$rc"
check 'and it reads no file list' no "$(has "$(cat "$GH_LOG")" '/files')"

MERGE_FREEZE='4200 cutting 1.3.0' run pr 12
check 'a freeze stops other PRs' 1 "$rc"
check 'the freeze names the PR it lets through and why' yes "$(has "$out" 'only #4200 may merge')"
check 'the freeze reason is printed' yes "$(has "$out" 'cutting 1.3.0')"

MERGE_FREEZE='4200 incident' FAKE_VERSION=1.3.0 FAKE_NPM='1.2.3 1.3.0' run pr 12
check 'a freeze stops an ordinary PR even with main published' 1 "$rc"

MERGE_FREEZE='#12 cutting 1.3.0' FAKE_FILES=VERSION run pr 12
check 'the frozen-for PR passes (with a leading #)' 0 "$rc"

MERGE_FREEZE='- incident on main' run pr 12
check 'a "-" freeze stops everything' 1 "$rc"
check 'it says nothing may merge' yes "$(has "$out" 'only nothing may merge')"

MERGE_FREEZE='   ' run pr 12
check 'a blank freeze is no freeze' 0 "$rc"

MERGE_FREEZE='12' run pr 12
check 'a freeze with no reason still lets its PR through' 0 "$rc"

FAKE_FAIL=version run pr 12
check 'an unreadable VERSION is exit 2' 2 "$rc"
FAKE_FAIL=compare run pr 12
check 'an unreadable merge base is exit 2' 2 "$rc"
PR_HEAD_SHA='' run pr 12
check 'no head SHA is exit 2' 2 "$rc"
check 'and says so' yes "$(has "$out" 'PR_HEAD_SHA is not a commit SHA')"

# --- group mode ---
run group 12 "$B" "$H"
check 'an ordinary queue entry passes' 0 "$rc"
check 'it reads VERSION'"'"'s tree entry at the group head' yes "$(has "$(cat "$GH_LOG")" "git/trees/$H ")"
check 'it does not ask npm' no "$(has "$(cat "$GH_LOG")" 'registry.npmjs.org')"

FAKE_VERSION=1.3.0 FAKE_NPM=1.2.3 run group 12 "$B" "$H"
check 'an entry on a base whose VERSION is not on npm passes (releases never hold main)' 0 "$rc"

release
FAKE_COMMITS=2 FAKE_NPM=1.2.3 run group 12 "$B" "$H"
check 'a release with an entry ahead of it fails' 1 "$rc"
check 'it says a release goes into the queue alone' yes "$(has "$out" "a release must go into the queue alone")"

MERGE_FREEZE='12 release' FAKE_FILES=VERSION FAKE_COMMITS=1 run group 12 "$B" "$H"
check 'a hand release alone in its group fails under a freeze alone' 1 "$rc"
check 'it says RELEASE_HAND_PR must name it' yes "$(has "$out" 'needs RELEASE_HAND_PR')"
RELEASE_HAND_PR="12@$P" FAKE_FILES=VERSION FAKE_COMMITS=1 run group 12 "$B" "$H"
check 'a hand release RELEASE_HAND_PR names, alone in its group, passes' 0 "$rc"
check 'with a notice' yes "$(has "$out" '::notice title=release-window::#12 passed rule 2')"
RELEASE_HAND_PR="12@$P" FAKE_FILES=VERSION FAKE_COMMITS=1 FAKE_VERSION=1.2.3 FAKE_NPM=1.2.2 run group 12 "$B" "$H"
check 'a hand release whose previous release is not on npm fails' 1 "$rc"
check 'it names the previous release' yes "$(has "$out" 'the previous release, dorkos@1.2.3, is not on npm yet')"
RELEASE_HAND_PR="12@$H" FAKE_FILES=VERSION FAKE_COMMITS=1 run group 12 "$B" "$H"
check 'a hand release named at another head fails in the queue' 1 "$rc"
check 'it says RELEASE_HAND_PR must name this head' yes "$(has "$out" "needs RELEASE_HAND_PR to be '12@<its head sha>'")"
check 'it compares base...head' yes "$(has "$(cat "$GH_LOG")" "compare/$B...$H")"
check 'it reads VERSION'"'"'s tree entry at the group head and its parent' yesyes \
  "$(has "$(cat "$GH_LOG")" "git/trees/$B")$(has "$(cat "$GH_LOG")" "git/trees/$H")"

RELEASE_HAND_PR="12@$P" FAKE_FILES=VERSION FAKE_COMMITS=3 run group 12 "$B" "$H"
check 'a release with PRs ahead of it fails' 1 "$rc"
check 'it says how many commits the group holds' yes "$(has "$out" 'holds 3 commits')"

MERGE_FREEZE='12 release' FAKE_FILES=VERSION FAKE_FAIL=compare run group 12 "$B" "$H"
check 'an unreadable compare is exit 2' 2 "$rc"
unrelease

MERGE_FREEZE='4200 cutting' run group 12 "$B" "$H"
check 'a freeze stops queue entries too' 1 "$rc"
MERGE_FREEZE='- incident on main' run group 12 "$B" "$H"
check 'a "-" freeze stops every queue entry' 1 "$rc"
run group 12 "$B" abc
check 'a short SHA is a usage error' 2 "$rc"

# --- open ---
run open
check 'open with no freeze' 0 "$rc"
MERGE_FREEZE='1 x' run open
check 'closed while frozen' 1 "$rc"
FAKE_VERSION=1.3.0 FAKE_NPM=1.2.3 run open
check 'open while a release is being cut' 0 "$rc"
check 'and open reads neither GitHub nor npm' no "$(grep -q . "$GH_LOG" && echo yes || echo no)"

# --- rerun-list ---
# Runs by workflow id, as release-window-refresh.yml lists them: the
# repository's own release-window (R), the copy organization ruleset 28474099
# runs in its place (S), and another workflow (O) whose run is also named
# release-window.
R=$(jq -n -L "$repo_root/.github/scripts" 'include "required-workflow-runs"; required_workflows["release-window"].repo')
S=$(jq -n -L "$repo_root/.github/scripts" 'include "required-workflow-runs"; required_workflows["release-window"].ruleset')
r() { printf '{"id":%s,"workflow_id":%s,"head_sha":"%s","conclusion":"%s","created_at":"2026-11-23T%s:00:00Z"}\n' "$@"; }
{
  r 1 "$R" aaa failure 10
  r 2 "$R" aaa success 11
  r 3 "$R" bbb success 10
  r 4 "$R" bbb failure 11
  r 5 "$R" ccc failure 11
  r 6 "$R" ddd cancelled 11
} >"$tmp/runs.json"
printf 'aaa\nbbb\nddd\neee\nfff\n' >"$tmp/heads.txt"
run rerun-list "$tmp/runs.json" "$tmp/heads.txt"
check 'rerun-list picks the latest failed run of an open head only' 4 "$out"
{ r 7 "$S" eee failure 10; r 8 999 eee failure 11; } >"$tmp/runs.json"
run rerun-list "$tmp/runs.json" "$tmp/heads.txt"
check 'rerun-list finds the ruleset copy, and never a run of another workflow' 7 "$out"
{ r 9 "$R" fff failure 10; r 10 999 fff failure 11; } >"$tmp/runs.json"
run rerun-list "$tmp/runs.json" "$tmp/heads.txt"
check 'rerun-list finds the repository copy when the ruleset copy is absent' 9 "$out"
{ r 11 "$S" eee failure 10; r 12 "$R" eee failure 11; r 13 "$S" fff success 11; r 14 "$R" fff failure 10; } >"$tmp/runs.json"
run rerun-list "$tmp/runs.json" "$tmp/heads.txt"
check "rerun-list takes each copy's latest run on its own" '11 12 14' "$(sort -n <<<"$out" | tr '\n' ' ' | sed 's/ $//')"

# --- usage ---
run
check 'no arguments is a usage error' 2 "$rc"
run pr
check 'pr with no number is a usage error' 2 "$rc"
run pr 0
check 'PR 0 is a usage error' 2 "$rc"
run bogus 1
check 'an unknown mode is a usage error' 2 "$rc"

run pr 12
check 'it makes no write call' no "$(grep -qE -- '-X|--method|-f |--field|--input' "$GH_LOG" && echo yes || echo no)"

echo "release-window-check fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
