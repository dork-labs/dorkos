#!/usr/bin/env bash
# release-window-check.sh — may this PR merge now, given a freeze and a release?
#
#   scripts/release-window-check.sh pr <pr-number>
#   scripts/release-window-check.sh group <pr-number> <base-sha> <head-sha>
#   scripts/release-window-check.sh open
#   scripts/release-window-check.sh rerun-list <runs.json> <open-heads.txt>
#   scripts/release-window-check.sh backmerge <pr-number> <head-sha>
#
# --help
# Purpose: may this PR merge now, given a merge freeze, and is a change to
#          VERSION on main the proven back-merge of a published release?
# Runs in: the required `release-window` check, and release-window-refresh.yml.
# To fix:  a freeze: nothing on your PR; wait for it to lift, and it re-runs by
#          itself. A change to VERSION: only the merge-tail app's back-merge,
#          or a hand release RELEASE_HAND_PR names at its head, changes it on
#          main (.claude/skills/system-release/SKILL.md). The WAIT line says which.
# Usage:   scripts/release-window-check.sh pr <pr> | group <pr> <base> <head> | open
#          scripts/release-window-check.sh rerun-list <runs.json> <open-heads.txt>
#          scripts/release-window-check.sh backmerge <pr> <head-sha>
# --help end
#
# The decision behind .github/workflows/release-window.yml (DOR-5102, DOR-5098),
# a required check, so GitHub enforces it whoever turns on auto-merge.
#
# THE RULES
#   1. Freeze. While the repository variable MERGE_FREEZE is set, only the PR
#      it names may merge. Format: "<pr-number> <reason>", or "- <reason>" to
#      freeze everything. Set and clear it with `gh variable set MERGE_FREEZE`
#      / `gh variable delete MERGE_FREEZE`: no PR is needed, so a freeze can
#      always be lifted. (It replaces .temp/coord/FREEZE.) It is an emergency
#      brake: no release step sets it, and each set and lift gets a line (who,
#      when, why) in the freeze log of ledger 261206-013548
#      (ci/ledger/261206-013548-release-window-no-freeze.md).
#   2. A release on main is the back-merge, proven. A PR into main that
#      changes VERSION passes only as the merge-tail app's back-merge, and
#      only when all of these hold (Security, DOR-5098 Q9):
#        (a) its author is dorkos-merge-tail[bot] (a Bot) and its head is
#            release-backmerge/vX.Y.Z in this repository;
#        (b) it changes only the release files below;
#        (c) VERSION at its head is X.Y.Z from the branch name, and dorkos@X.Y.Z
#            is on npm;
#        (d) each release file matches the file at tag vX.Y.Z's commit.
#      Release files (what scripts/release/plan.ts and backmerge-pick.ts write):
#        - VERSION, CHANGELOG.md, docs/changelog.mdx, docs/changelog-archive.mdx:
#          modified, each the same blob as at the tag;
#        - the five package.json files (version-files.ts PACKAGE_FILES): only
#          `version` changes (the JSON against the merge base's, with it
#          removed), and it is X.Y.Z at the head and at the tag;
#        - docs/api/openapi.json: only `info.version`, the same way, and byte
#          for byte the one `"version": "<old>"` becomes `"version": "X.Y.Z"`;
#        - changelog/archive/CHANGELOG-v0.1.0-to-vA.B.C.md: added as the tag's
#          blob, or removed and absent at the tag; changelog/unreleased/*.md:
#          removed, and absent at the tag;
#        - agent-release-notes.ts (backmerge-checks.ts AGENT_NOTES_FILE): only
#          `version: 'next',` lines become `version: 'X.Y.Z',`, each a note
#          that is `next` at the tag.
#      Whether VERSION changes is VERSION's root tree entry (git/trees: mode
#      and blob, a regular file only) at the PR's merge base and head, never
#      the file list. In the queue that is the named PR's own diff, and only
#      while main's queue groups ALLGREEN; the group's head must be the PR's
#      squash commit, changing VERSION exactly when the PR head does, and on a
#      back-merge carry each whole file proven at the PR head, and in the
#      manifests, API document and notes only the version change against its
#      parent ("head moved" otherwise). When it changes, pulls/N/files must
#      list all of the PR's changed_files (the list stops at 3000) and name
#      VERSION; each file is read as data through its tree entry and blob, and
#      on a back-merge the group's squash changes only the listed files. A PR
#      into another branch (release/v*) passes this rule
#      (release-branch-contents judges it). In the queue, a PR that changes
#      VERSION is alone and VERSION at the base is on npm.
#      TRANSITIONAL hand release (Security, #4966 and Dec 8; its removal is
#      DOR-5612): any other author's PR that changes VERSION on main passes
#      only while the repository variable RELEASE_HAND_PR is exactly
#      "<pr-number>@<40-hex head SHA>" naming this PR at this head, and only
#      when it changes nothing but (b)'s release files by name and status.
#      Anything else in the variable counts as unset. RELEASE_HAND_PR freezes
#      nothing; each pass prints a ::notice and a job summary line, and a
#      value naming a PR that is no longer open prints a ::warning so it gets
#      cleared. MERGE_FREEZE no longer lets a release through.
#   Every other PR passes. Releases never hold main (Dec 2026, ledger
#   261206-013548): the old rule 3 ("no PR merges until main's VERSION is on
#   npm") is gone. What ships is the tag's commit P, which the ship gate
#   (scripts/release-gate.sh) re-proves at tag and publish time, so merges
#   after P change nothing that ships.
#
# `open` exits 0 when no freeze is set, 1 when one is. `rerun-list` prints the
# ids of the latest failed run of each copy of the workflow on a head that is
# still an open PR's. release-window-refresh.yml uses both: nothing else
# re-runs the check when a freeze lifts.
#
# `backmerge <pr> <head-sha>` answers one narrower question for
# scripts/pr-gates-check.sh: is this open PR, at exactly this head, the
# merge-tail app's back-merge into main, proven by rule 2? The cloud review
# cannot review the app's PR (it treats an app author as untrusted and denies
# its own helper), so pr-gates takes this proof in place of Security's
# sign-off (ledger 261215-230000). It is rule 2's merge-tail path and nothing
# else: the app as a Bot, release-backmerge/vX.Y.Z in this repository, into
# main, open, the head unmoved, VERSION changing, (b) to (d). MERGE_FREEZE and
# RELEASE_HAND_PR count for nothing here (release-window judges those). Exit
# 0 prints `backmerge vX.Y.Z pr=<pr> head=<sha>` as its last stdout line; 1
# is not one (silent when the branch is not release-backmerge/*, else the
# WAIT reason on stderr); 2 a failed read.
#
# Reads only, through `gh api` (GH overrides the binary) and the public npm
# registry (CURL overrides). REPO defaults to $GITHUB_REPOSITORY, then
# dork-labs/dorkos; NPM_PACKAGE defaults to dorkos. In `pr` mode the workflow
# passes the pull request's facts from its event, as env only: PR_BASE_REF and
# PR_HEAD_SHA (every PR), PR_AUTHOR, PR_AUTHOR_TYPE, PR_HEAD_REPO and
# PR_HEAD_REF. In `group` mode the same facts come from pulls/<pr>.
#
# Exit codes: 0 may merge; 1 may not (the reason is printed); 2 usage, or a
# GitHub or npm read failed (named). It fails closed (an npm outage blocks a
# back-merge; only rule 2 reads npm).
#
# Fixtures: scripts/test-release-window-check.sh (rule 1, the queue, open,
# rerun-list), scripts/test-release-window-backmerge.sh (rule 2 and its
# proof, scripts/release/release-window-proof.sh) and
# scripts/test-release-window-queue.sh (how a change to VERSION is seen).

# --help (DOR-4950). A gate checked out alone, as the PR-side gates are, runs without it.
gate_help="$(dirname "$0")/lib/gate-help.sh"
# shellcheck source=lib/gate-help.sh
[ ! -r "$gate_help" ] || . "$gate_help"

set -euo pipefail

GH=${GH:-gh}
CURL=${CURL:-curl}
REPO=${REPO:-${GITHUB_REPOSITORY:-dork-labs/dorkos}}
PKG=${NPM_PACKAGE:-dorkos}

# Rule 2: the merge-tail app (daily-release.sh BACKMERGE_AUTHOR), its branch
# (backmerge.ts BACKMERGE_BRANCH) and the release files named in the header.
MERGE_TAIL_APP='dorkos-merge-tail[bot]'
BACKMERGE_REF_RE='^release-backmerge/v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'
SHA_RE='^[0-9a-f]{40}$'
NOTES_FILE='apps/server/src/services/session/new-since/agent-release-notes.ts'
ARCHIVE_RE='^changelog/archive/CHANGELOG-v0\.1\.0-to-v[0-9]+\.[0-9]+\.[0-9]+\.md$'
FRAGMENT_RE='^changelog/unreleased/[A-Za-z0-9][A-Za-z0-9._-]*\.md$'

work=$(mktemp -d -t release-window.XXXXXX)
trap 'rm -rf "$work"' EXIT

usage() {
  sed -n '4,8p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
  exit 2
}
err() {
  echo "release-window-check: $*" >&2
  exit 2
}
no() {
  echo "WAIT: $*" >&2
  exit 1
}

# gh_read <out> <api args...>: 0 read, 3 when GitHub answered 404, 2 otherwise.
gh_read() {
  local out=$1
  shift
  "$GH" api "$@" >"$out" 2>"$work/stderr" && return 0
  grep -q 'HTTP 404' "$work/stderr" && return 3
  return 2
}

# VERSION at a commit or branch, strict x.y.z: the blob of its root tree
# entry (tree_entry), which must be a regular file.
version_at() {
  local v
  tree_entry "$1" VERSION
  [[ "$ENTRY" =~ ^100(644|755)\ blob\ [0-9a-f]{40}$ ]] || err "VERSION at $1 is not a regular file ('$ENTRY')"
  v=$("$GH" api "repos/$REPO/git/blobs/${ENTRY##* }" -H 'Accept: application/vnd.github.raw') ||
    err "could not read VERSION at $1 (git/blobs API)"
  v=$(tr -d '[:space:]' <<<"$v")
  [[ "$v" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || err "VERSION at $1 is not x.y.z ('$v')"
  echo "$v"
}

# 0 when $PKG@$1 is on npm, 1 when npm says it is not, exit 2 otherwise.
on_npm() {
  local code
  code=$("$CURL" -s -o /dev/null -w '%{http_code}' --max-time 20 "https://registry.npmjs.org/$PKG/$1") || code=000
  case "$code" in
    200) return 0 ;;
    404) return 1 ;;
    *) err "npm answered $code for $PKG@$1" ;;
  esac
}

# 0 when MERGE_FREEZE names PR $1 ("<pr-number> <reason>", "#" allowed). It is
# only ever the repository variable (`vars.MERGE_FREEZE`, passed as env by
# main's copy of release-window.yml); nothing a PR controls sets it.
freeze_names() {
  local freeze allowed
  freeze=$(sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' <<<"${MERGE_FREEZE:-}")
  allowed=${freeze%%[[:space:]]*}
  allowed=${allowed#\#}
  [[ "$allowed" =~ ^[1-9][0-9]*$ ]] && [ "$allowed" = "$1" ]
}

# Rule 2's hand release. RELEASE_HAND_PR is only ever the repository variable
# (`vars.RELEASE_HAND_PR`, passed as env by main's copy of release-window.yml),
# exactly "<pr-number>@<40-hex head SHA>" after trimming; anything else counts
# as unset. hand_release <pr> <head-sha>: 0 when it names that PR at that head.
HAND_PR='' HAND_SHA=''
hand_release_parse() {
  local v
  v=$(sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' <<<"${RELEASE_HAND_PR:-}")
  HAND_PR='' HAND_SHA=''
  [[ "$v" =~ ^([1-9][0-9]*)@([0-9a-f]{40})$ ]] || return 1
  HAND_PR=${BASH_REMATCH[1]} HAND_SHA=${BASH_REMATCH[2]}
}
hand_release() {
  hand_release_parse && [ "$HAND_PR" = "$1" ] && [ "$HAND_SHA" = "$2" ]
}

# A RELEASE_HAND_PR left behind names a PR that is no longer open: say so, so
# whoever cut the release clears it. A warning only; a failed read is ignored.
warn_stale_hand_release() {
  local state
  [ -n "${RELEASE_HAND_PR:-}" ] || return 0
  if ! hand_release_parse; then
    echo "::warning title=release-window::RELEASE_HAND_PR is set but is not '<pr>@<head sha>'; it counts as unset. Clear it."
    return 0
  fi
  state=$("$GH" api "repos/$REPO/pulls/$HAND_PR" --jq .state 2>/dev/null) || return 0
  [ "$state" = open ] ||
    echo "::warning title=release-window::RELEASE_HAND_PR names #$HAND_PR, which is $state. Clear it: gh variable delete RELEASE_HAND_PR"
}

# Rule 1. Prints nothing and returns when the PR may pass the freeze.
check_freeze() {
  local pr=$1 freeze allowed reason
  freeze=$(sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' <<<"${MERGE_FREEZE:-}")
  [ -n "$freeze" ] || return 0
  allowed=${freeze%%[[:space:]]*}
  reason=${freeze#"$allowed"}
  reason=${reason#"${reason%%[![:space:]]*}"}
  allowed=${allowed#\#}
  if freeze_names "$pr"; then
    echo "Freeze is on, and #$pr is the PR it lets through (${reason:-no reason given})."
    return 0
  fi
  [[ "$allowed" =~ ^[1-9][0-9]*$ ]] && allowed="#$allowed" || allowed="nothing"
  no "merges are frozen (${reason:-no reason given}); only $allowed may merge. Whoever set MERGE_FREEZE lifts it; this check re-runs within 15 minutes."
}

# tree_entry <commit> <path>: ENTRY is the path's "<mode> <type> <sha>" in
# <commit>'s git tree, read through git/trees on the path's folder (the
# contents API answers a symlink to a regular file as that file), or "absent"
# when the commit has no such path. A failed read, or a missing commit, exits 2.
ENTRY=''
tree_entry() {
  local dir=${2%/*} tree=$1 rc=0
  [ "$dir" != "$2" ] || dir=''
  [ -z "$dir" ] || tree="$1%3A${dir//\//%2F}"
  gh_read "$work/tree" "repos/$REPO/git/trees/$tree" \
    --jq 'if .truncated then error("truncated") else .tree[] | [.path, .mode, .type, .sha] | @tsv end' || rc=$?
  # A missing folder is an absent path only when the commit itself is there.
  [ "$rc" != 3 ] || [ -z "$dir" ] || ! gh_read "$work/root" "repos/$REPO/git/trees/$1" --jq .sha || {
    ENTRY=absent
    return 0
  }
  [ "$rc" = 0 ] || err "could not read the git tree for $2 at ${1:0:12} (git/trees API)"
  ENTRY=$(awk -F '\t' -v n="${2##*/}" '$1 == n { print $2, $3, $4 }' "$work/tree")
  ENTRY=${ENTRY:-absent}
}

# Whether VERSION changes is VERSION's root tree entry (mode and blob), never
# the file list (which stops at 3000 files). version_blob <commit> sets VBLOB
# to it, or "absent"; anything but a regular file (100644, 100755) is refused.
VBLOB=''
version_blob() {
  tree_entry "$1" VERSION
  VBLOB=$ENTRY
  [ "$VBLOB" = absent ] || [[ "$VBLOB" =~ ^100(644|755)\ blob\ [0-9a-f]{40}$ ]] ||
    no "VERSION at ${1:0:12} is not a regular file (its tree entry is '$VBLOB')."
}
# version_changes <from> <to>: 0 when VERSION's mode, blob or presence differs.
version_changes() {
  local from
  version_blob "$1"
  from=$VBLOB
  version_blob "$2"
  [ "$from" != "$VBLOB" ]
}

# merge_base <base> <head> <pr>: MERGE_BASE, through the compare API.
merge_base() {
  gh_read "$work/base" "repos/$REPO/compare/$1...$2" --jq .merge_base_commit.sha ||
    err "could not read #$3's merge base with $1 (compare API)"
  MERGE_BASE=$(cat "$work/base")
  [[ "$MERGE_BASE" =~ $SHA_RE ]] || err "could not read #$3's merge base with $1 (compare API)"
}

# read_pull <pr>: FACTS from pulls/<pr> (author, type, head repository, ref,
# SHA, changed_files).
FACTS=()
read_pull() {
  gh_read "$work/pull" "repos/$REPO/pulls/$1" \
    --jq '[.user.login, .user.type, (.head.repo.full_name // ""), .head.ref, .head.sha, (.changed_files | tostring)] | @tsv' ||
    err "could not read #$1 (pulls API)"
  IFS=$'\t' read -r -a FACTS <"$work/pull" || true
  [ "${#FACTS[@]}" = 6 ] || err "could not read #$1 (pulls API)"
}

# release_files <pr>, for a change to VERSION: FACTS (read_pull) and the files
# into $work/files, "<status>\t<filename>\t<previous filename>" per line
# (@tsv). Refuses unless GitHub lists all changed_files.
release_files() {
  local listed
  [ "${#FACTS[@]}" = 6 ] || read_pull "$1"
  "$GH" api --paginate "repos/$REPO/pulls/$1/files?per_page=100" \
    --jq '.[] | [.status, .filename, (.previous_filename // "")] | @tsv' >"$work/files" ||
    err "could not read the files of #$1"
  listed=$(wc -l <"$work/files" | tr -d ' ')
  [ "$listed" = "${FACTS[5]}" ] || no "(b) GitHub lists $listed of #$1's ${FACTS[5]} changed files, so they cannot all be checked."
}

# The queue judges each entry by its PR's own diff, which holds only while every
# entry's own checks gate its merge: main's merge queue must group ALLGREEN
# (Security; re-rule with Security before HEADGREEN, ledger 261031-091500).
check_grouping() {
  local g
  gh_read "$work/rules" --paginate "repos/$REPO/rules/branches/main?per_page=100" \
    --jq '.[] | select(.type == "merge_queue") | .parameters.grouping_strategy' ||
    err "could not read main's merge queue rule (rules API)"
  g=$(sort -u "$work/rules" | paste -sd, -)
  [ "$g" = ALLGREEN ] || no "main's merge queue groups '${g:-nothing}', not ALLGREEN, and this check judges an entry by its own diff only under ALLGREEN. Re-rule it with Security."
}

# group_commit <pr> <group-head>: the group's head is #<pr>'s squash commit
# (the queue merges SQUASH: one parent, the title ending "(#<pr>)"); its
# parent into GROUP_PARENT. GitHub names no PR head for a queue entry, so the
# head the group took is bound to pulls/<pr>'s by content (below, and
# group_took in the proof).
GROUP_PARENT=''
group_commit() {
  local parents title
  gh_read "$work/commit.json" "repos/$REPO/commits/$2" &&
    jq -r '[(.parents | length | tostring), (.parents[0].sha // ""), (.commit.message | split("\n")[0])] | @tsv' \
      "$work/commit.json" >"$work/commit" || err "could not read the merge group's head ${2:0:12} (commits API)"
  IFS=$'\t' read -r parents GROUP_PARENT title <"$work/commit" || true
  [ "$parents" = 1 ] && [[ "$GROUP_PARENT" =~ $SHA_RE ]] && [[ "$title" == *" (#$1)" ]] ||
    no "the merge group's head ${2:0:12} is not #$1's squash commit (one parent, its title ending '(#$1)')."
}

# (b) for PR $1, after release_files: the names and statuses are only release
# files, VERSION among them.
release_names_only() {
  local pr=$1 status file prev
  awk -F '\t' '$2 == "VERSION" { f = 1 } END { exit !f }' "$work/files" ||
    no "(b) VERSION changes at #$pr's head, and GitHub's list of its files does not name it."
  while IFS=$'\t' read -r status file prev; do
    case "$status:$file" in
      modified:VERSION | modified:CHANGELOG.md | modified:docs/changelog.mdx | modified:docs/changelog-archive.mdx) ;;
      modified:package.json | modified:packages/cli/package.json | modified:packages/cloud-api/package.json) ;;
      modified:packages/connector-providers/package.json | modified:apps/desktop/package.json) ;;
      modified:docs/api/openapi.json | "modified:$NOTES_FILE") ;;
      added:* | removed:*) [[ "$file" =~ $ARCHIVE_RE ]] || { [ "$status" = removed ] && [[ "$file" =~ $FRAGMENT_RE ]]; } ||
        no "(b) #$pr changes $file ($status), which is not a release file." ;;
      renamed:*) [[ "$file" =~ $ARCHIVE_RE && "$prev" =~ $ARCHIVE_RE ]] ||
        no "(b) #$pr renames a file to $file, which is not the changelog archive roll." ;;
      *) no "(b) #$pr changes $file ($status), which is not a release file." ;;
    esac
  done <"$work/files"
}

# Rule 2 for PR $1 into main that changes VERSION, after release_files.
# Returns when the PR is the merge-tail app's proven back-merge, or a hand
# release RELEASE_HAND_PR names at its head that changes only release files;
# refuses otherwise, whatever MERGE_FREEZE says. $2 is pr or group.
check_release() {
  local pr=$1 mode=$2 status file prev kind kind_sha raw rc=0
  # The event's facts (pr mode); the queue's are pulls/<pr>'s.
  local author=${PR_AUTHOR:-} type=${PR_AUTHOR_TYPE:-} head_repo=${PR_HEAD_REPO:-}
  local head_ref=${PR_HEAD_REF:-} head_sha=${PR_HEAD_SHA:-}
  if [ "$mode" = group ]; then
    author=${FACTS[0]} type=${FACTS[1]} head_repo=${FACTS[2]} head_ref=${FACTS[3]} head_sha=${FACTS[4]}
  fi

  [[ "$head_sha" =~ $SHA_RE ]] || err "#$pr has no head SHA"
  [ "${FACTS[4]}" = "$head_sha" ] || no "#$pr's head moved after this run started; the run for its new head decides."

  # (a) The author and the head. A hand release is any other author's PR.
  if [ "$author" != "$MERGE_TAIL_APP" ] || [ "$type" != Bot ]; then
    hand_release "$pr" "$head_sha" ||
      no "(a) #$pr changes VERSION, and only the merge-tail app's back-merge may (its author is not $MERGE_TAIL_APP). A release by hand needs RELEASE_HAND_PR to be '$pr@<its head sha>' (release.md)."
    [ "$head_repo" = "$REPO" ] || no "(a) #$pr changes VERSION from another repository's branch; a hand release's head is in $REPO."
    release_names_only "$pr"
    if [ "$mode" = group ]; then
      # shellcheck source=release/release-window-proof.sh
      . "$(dirname "${BASH_SOURCE[0]}")/release/release-window-proof.sh" || err "could not load rule 2's proof"
      group_files_listed
    fi
    # The record of each use (Security, #4966): the PR number and head only.
    echo "::notice title=release-window::#$pr passed rule 2 as a hand release RELEASE_HAND_PR names at ${head_sha:0:12}."
    [ -z "${GITHUB_STEP_SUMMARY:-}" ] ||
      echo "- release-window: #$pr passed rule 2 as a hand release RELEASE_HAND_PR names at ${head_sha:0:12}." >>"$GITHUB_STEP_SUMMARY"
    echo "OK: #$pr changes VERSION as a hand release: RELEASE_HAND_PR names it at this head, and it changes only release files."
    return 0
  fi
  [ "$head_repo" = "$REPO" ] || no "(a) #$pr changes VERSION from another repository's branch; a back-merge's head is in $REPO."
  [[ "$head_ref" =~ $BACKMERGE_REF_RE ]] || no "(a) #$pr changes VERSION, and its head branch is not release-backmerge/vX.Y.Z."
  V=${head_ref#release-backmerge/v}
  HEAD=$head_sha
  # shellcheck source=release/release-window-proof.sh
  . "$(dirname "${BASH_SOURCE[0]}")/release/release-window-proof.sh" || err "could not load rule 2's proof"

  # (b) The names and statuses.
  release_names_only "$pr"

  # (c) VERSION names the branch's version, and npm has it.
  raw=$(version_at "$HEAD")
  [ "$raw" = "$V" ] || no "(c) VERSION at #$pr's head is not $V, the version its branch names."
  on_npm "$V" || no "(c) $PKG@$V is not on npm, so #$pr is not a back-merge of a published release."

  # (d) Against tag vX.Y.Z's commit (an annotated tag peeled once).
  gh_read "$work/tag" "repos/$REPO/git/ref/tags/v$V" --jq '[.object.type, .object.sha] | @tsv' || rc=$?
  case $rc in 0) ;; 3) no "(d) there is no tag v$V to compare #$pr with." ;; *) err "could not read tag v$V" ;; esac
  IFS=$'\t' read -r kind kind_sha <"$work/tag" || true
  if [ "$kind" = tag ] && [[ "$kind_sha" =~ $SHA_RE ]]; then
    gh_read "$work/tag" "repos/$REPO/git/tags/$kind_sha" --jq '[.object.type, .object.sha] | @tsv' ||
      err "could not read the annotated tag v$V"
    IFS=$'\t' read -r kind kind_sha <"$work/tag" || true
  fi
  [ "$kind" = commit ] && [[ "$kind_sha" =~ $SHA_RE ]] || no "(d) tag v$V does not name a commit."
  TAG=$kind_sha
  merge_base main "$HEAD" "$pr"

  while IFS=$'\t' read -r status file prev; do
    case "$status:$file" in
      modified:docs/api/openapi.json) one_field "$file" .info.version ;;
      *:package.json | *:packages/*/package.json | *:apps/desktop/package.json) one_field "$file" .version ;;
      "modified:$NOTES_FILE") only_stamped_notes ;;
      modified:* | added:*) same_as_tag "$file" ;;
      removed:*) absent_at_tag "$file" ;;
      renamed:*) same_as_tag "$file" && absent_at_tag "$prev" ;;
    esac
  done <"$work/files"
  [ "$mode" = pr ] || group_took "$GROUP_HEAD"
  echo "OK: #$pr is the merge-tail app's back-merge of v$V: only release files, $PKG@$V is on npm, and each matches tag v$V's commit ${TAG:0:12}."
}

check_pr_number() { [[ "${1:-}" =~ ^[1-9][0-9]*$ ]] || usage; }
check_sha() { [[ "${1:-}" =~ ^[0-9a-f]{40}$ ]] || usage; }

mode=${1:-}
case "$mode" in
  pr)
    [ $# -eq 2 ] || usage
    check_pr_number "$2"
    pr=$2
    warn_stale_hand_release
    check_freeze "$pr"
    [ -n "${PR_BASE_REF:-}" ] || err "PR_BASE_REF is not set, so #$pr's base is not known"
    [[ "$PR_BASE_REF" =~ ^[A-Za-z0-9._/-]+$ && "$PR_BASE_REF" != *..* ]] ||
      no "#$pr's base branch name is not one this check reads (letters, digits, . _ / - and no '..')."
    [[ "${PR_HEAD_SHA:-}" =~ $SHA_RE ]] || err "PR_HEAD_SHA is not a commit SHA, so #$pr's head is not known"
    merge_base "$PR_BASE_REF" "$PR_HEAD_SHA" "$pr"
    if version_changes "$MERGE_BASE" "$PR_HEAD_SHA"; then
      [ "$PR_BASE_REF" = main ] || {
        echo "OK: #$pr changes VERSION into a branch other than main; release-branch-contents judges it there."
        exit 0
      }
      release_files "$pr"
      check_release "$pr" pr
      exit 0
    fi
    echo "OK: #$pr may merge (no freeze, and it does not change VERSION)."
    ;;
  group)
    [ $# -eq 4 ] || usage
    check_pr_number "$2"
    check_sha "$3"
    check_sha "$4"
    pr=$2 base=$3 head=$4
    warn_stale_hand_release
    check_freeze "$pr"
    check_grouping
    read_pull "$pr"
    group_commit "$pr" "$head"
    took=${FACTS[4]} GROUP_HEAD=$head own=no taken=no
    [[ "$took" =~ $SHA_RE ]] || err "#$pr has no head SHA"
    # Rule 2 reads the PR's own diff; the commit the group took for it must agree.
    merge_base main "$took" "$pr"
    ! version_changes "$MERGE_BASE" "$took" || own=yes
    ! version_changes "$GROUP_PARENT" "$head" || taken=yes
    [ "$own" = "$taken" ] || no "#$pr's head moved: a change to VERSION at its head ${took:0:12} is '$own', and in the commit its merge group took '$taken'. The run for its new head decides."
    if [ "$own" = yes ]; then
      release_files "$pr"
      n=$("$GH" api "repos/$REPO/compare/$base...$head" --jq .total_commits) || err "could not compare the merge group"
      [ "$n" = 1 ] || no "#$pr changes VERSION: a release must go into the queue alone, and its group holds $n commits. Wait for the PRs ahead of it to land, then queue it again."
      check_release "$pr" group
      v=$(version_at "$base")
      on_npm "$v" || no "the previous release, $PKG@$v, is not on npm yet."
      echo "OK: release #$pr is alone in its merge group."
      exit 0
    fi
    echo "OK: #$pr may merge (no freeze, and it does not change VERSION)."
    ;;
  open)
    [ $# -eq 1 ] || usage
    freeze=$(tr -d '[:space:]' <<<"${MERGE_FREEZE:-}")
    [ -z "$freeze" ] || {
      echo "closed: MERGE_FREEZE is set"
      exit 1
    }
    echo "open: no freeze"
    ;;
  backmerge)
    [ $# -eq 3 ] || usage
    check_pr_number "$2"
    check_sha "$3"
    pr=$2 want=$3
    # Not a back-merge branch: one read, then say nothing, so every other PR's
    # pr-gates log stays as it was.
    gh_read "$work/ref" "repos/$REPO/pulls/$pr" --jq .head.ref || err "could not read #$pr (pulls API)"
    [[ "$(cat "$work/ref")" =~ $BACKMERGE_REF_RE ]] || exit 1
    read_pull "$pr"
    [ "${FACTS[3]}" = "$(cat "$work/ref")" ] || no "#$pr's head branch changed while this check read it."
    gh_read "$work/state" "repos/$REPO/pulls/$pr" --jq '[.state, .base.ref] | @tsv' ||
      err "could not read #$pr (pulls API)"
    IFS=$'\t' read -r state base <"$work/state" || true
    [ "$state" = open ] || no "#$pr is not open."
    [ "$base" = main ] || no "#$pr is not into main."
    # The merge-tail path only: never the hand release, whatever the variable says.
    [ "${FACTS[0]}" = "$MERGE_TAIL_APP" ] && [ "${FACTS[1]}" = Bot ] ||
      no "(a) #$pr's author is not $MERGE_TAIL_APP."
    RELEASE_HAND_PR=''
    [ "${FACTS[4]}" = "$want" ] || no "#$pr's head is now ${FACTS[4]:0:10}, not ${want:0:10}."
    PR_AUTHOR=${FACTS[0]} PR_AUTHOR_TYPE=${FACTS[1]} PR_HEAD_REPO=${FACTS[2]}
    PR_HEAD_REF=${FACTS[3]} PR_HEAD_SHA=$want
    merge_base main "$want" "$pr"
    version_changes "$MERGE_BASE" "$want" || no "#$pr does not change VERSION, so it is not a release."
    release_files "$pr"
    check_release "$pr" pr
    # The file list was read live: a force-push after the head check could
    # have swapped it for another head's. Same head again, or no pass.
    gh_read "$work/again" "repos/$REPO/pulls/$pr" --jq .head.sha || err "could not read #$pr (pulls API)"
    [ "$(cat "$work/again")" = "$want" ] || no "#$pr's head moved while this check read it."
    echo "backmerge v$V pr=$pr head=$want"
    ;;
  rerun-list)
    [ $# -eq 3 ] || usage
    # runs.json: the open heads' runs, one REST run object per line, each with
    # {id, workflow_id, head_sha, conclusion, created_at}. open-heads.txt: one
    # head SHA per line, of the open PRs. Only release-window's two copies
    # count, by workflow id (the repository's own and organization ruleset
    # 28474099's, in .github/scripts/required-workflow-runs.jq), each on its own.
    lib=${REQUIRED_WORKFLOW_RUNS_LIB:-$(dirname "${BASH_SOURCE[0]}")/../.github/scripts}
    jq -rs -L "$lib" --rawfile heads "$3" 'include "required-workflow-runs";
      ($heads | split("\n") | map(select(length > 0))) as $open
      | runs_of("release-window")
      | group_by([.head_sha, .workflow_id])[]
      | max_by(.created_at)
      | select(.conclusion == "failure" and (.head_sha as $h | $open | index($h)))
      | .id' "$2" || err "could not read $2"
    ;;
  *) usage ;;
esac
