# shellcheck shell=bash disable=SC2034 # PREV and PREV_WHY are read by daily-release.sh facts
# daily-release-previous.sh — PREVIOUS, the version the next cut starts from
# (DOR-5123 go-live, G3). Sourced by scripts/daily-release.sh for `facts`,
# never run on its own: it uses that file's settings and helpers (GH, NPM,
# REPO, PACKAGE, SEMVER, SHA_RE, tag_commit, rollback_facts).
#
# npm is the authority on what is released. PREVIOUS is npm's `latest` for
# dorkos, and only when tag v<latest> names that release's commit. GitHub's
# Latest release is never read: a held desktop draft, or a Latest that is
# older or missing, says nothing about what npm has.
#
# "That release's commit" is the commit that made VERSION read <latest>: a
# commit with one parent, VERSION <latest> there and something else in its
# parent. That is the daily release commit R (its one parent is P, whose
# VERSION is the release before) and the `chore(release)` commit a release by
# hand lands on main. When release/v<latest> exists, the tag must also be at
# its tip, as the surfaces and back-merge steps require (release_commit).
#
# PICKS ABOVE THE RELEASE COMMIT. Release/* PRs merge rebase-only, so a pick
# of main that lands after the cut sits on top of the release commit and the
# tag goes on the pick (v0.159.0: the tag at 4276b0fd, a pick of fe9b95f1 on
# the release commit 5ea44ffc). The tag's commit steps down to the release
# commit by release_point's rule (scripts/daily-release.sh): each commit
# stepped over has one parent and exactly one `(cherry picked from commit
# <sha>)` line whose source is on main, at most 20; a commit with a pick line
# that breaks it keeps the refusal. Every check below, the re-cut one too, is
# then made on that commit; the tag must still be at the branch tip.
#
# A RE-CUT BY HAND (recut_facts; the 0.153.3 re-cut, #5710). A release by hand
# can be re-cut before it ships: a second `chore(release): v<latest> ...`
# commit lands on main after the first, with other PRs in between, takes
# their changelog fragments into the changelog, and the tag goes on it. VERSION
# already reads <latest> in its parent, so it is not the commit that made
# VERSION read <latest>. The tag at such a commit T still agrees when all of
# these hold, read GET only:
#   - T has one parent, its subject is `chore(release): v<latest>` (alone or
#     followed by a space), and VERSION reads <latest> at T;
#   - T changes only changelog files: CHANGELOG.md, docs/changelog.mdx and
#     docs/changelog-archive.mdx modified, changelog/unreleased/*.md removed,
#     and the changelog/archive roll. That is a subset of the release files
#     scripts/release-window-check.sh (release_names_only) lets a release
#     change on main: a re-cut changes no version, so VERSION, the package.json
#     files, the API document and agent-release-notes.ts are refused here.
#     GitHub lists at most 300 files on a commit; 300 or more is refused;
#   - T is on main's history: compare T...main (base T, head main) reads
#     ahead or identical;
#   - the newest commit before T that changed VERSION (commits?path=VERSION)
#     is the commit that made VERSION read <latest> (one parent, VERSION
#     <latest> there and something else in its parent), and its subject is
#     `chore(release): v<latest>` too.
# Anything else keeps the refusal, naming the commit and the condition.
#
# A vX.Y.Z tag newer than <latest> also disagrees: npm and the tags must
# name the same newest release.
#
# previous_facts sets PREV and PREV_WHY and returns 0: PREV is <latest> when
# the tag agrees, and PREV_WHY says why not when it does not (`decide`
# refuses the cut on it). A read that fails returns 1 with PREV_WHY naming it.
#
# rollback_for (DOR-5605) reads, for a cut or advance, whether the branch
# waiting to RESUME is a rollback cut that stopped after its branch.

PREV='' PREV_WHY=''

# version_at <sha>: VERSION at that commit, whitespace dropped. GET only.
version_at() {
  "$GH" api "repos/$REPO/contents/VERSION?ref=$1" --jq '.content | @base64d | gsub("\\s"; "")'
}

# npm_and_tags: NPM_LATEST, npm's latest dorkos (X.Y.Z); TAG_REFS, every
# refs/tags/v* ref; NEWEST_TAG, the highest vX.Y.Z tag without its v, or
# nothing. Returns 1 with PREV_WHY naming the read that failed. The dispatch
# inputs read the same two (scripts/release/daily-release-inputs.sh).
NPM_LATEST='' TAG_REFS='' NEWEST_TAG=''
npm_and_tags() {
  if ! NPM_LATEST=$("$NPM" view "$PACKAGE" dist-tags.latest 2>/dev/null) || ! [[ "$NPM_LATEST" =~ $SEMVER ]]; then
    PREV_WHY='npm latest'
    return 1
  fi
  if ! TAG_REFS=$("$GH" api --paginate "repos/$REPO/git/matching-refs/tags/v" --jq '.[].ref') ||
    ! NEWEST_TAG=$(jq -rRs --arg re "$SEMVER" '[split("\n")[] | ltrimstr("refs/tags/v") | select(test($re))]
      | sort_by(split(".") | map(tonumber)) | last // ""' <<<"$TAG_REFS"); then
    PREV_WHY='tags'
    return 1
  fi
}

# release_subject <version> <subject>: `chore(release): v<version>`, alone or
# followed by a space.
release_subject() { [ "$2" = "chore(release): v$1" ] || [[ "$2" == "chore(release): v$1 "* ]]; }

# The changelog roll and fragments, as scripts/release-window-check.sh names
# them (ARCHIVE_RE, FRAGMENT_RE; test-daily-release-cut.sh checks they agree).
RECUT_ARCHIVE_RE='^changelog/archive/CHANGELOG-v0\.1\.0-to-v[0-9]+\.[0-9]+\.[0-9]+\.md$'
RECUT_FRAGMENT_RE='^changelog/unreleased/[A-Za-z0-9][A-Za-z0-9._-]*\.md$'

# recut_facts <version> [<commit>]: tag v<version> is at T (or <commit>, the
# commit under the cherry-picks above T), VERSION reads <version> there and in
# its parent. Empties PREV_WHY when it is a re-cut by hand (header), and
# otherwise sets it to the condition that failed. A read that fails returns 1
# with PREV_WHY naming it. GET only.
recut_facts() {
  local v=$1 c=${2:-$T} raw subject n status file prev first parents at before
  local not="tag v$v is at ${T:0:12}, which"
  [ "$c" = "$T" ] || not="tag v$v is at ${T:0:12}, on cherry-picks of main above ${c:0:12}, which"
  not="$not is not the commit that made VERSION read $v nor a re-cut of it"
  if ! raw=$("$GH" api "repos/$REPO/commits/$c" --jq '(.commit.message | split("\n")[0]), (.files | length | tostring),
    (.files[] | [.status, .filename, (.previous_filename // "")] | @tsv)'); then
    PREV_WHY="tag v$v's commit files"
    return 1
  fi
  { IFS= read -r subject && IFS= read -r n; } <<<"$raw"
  if ! release_subject "$v" "$subject"; then
    PREV_WHY="$not: its subject is not chore(release): v$v"
    return 0
  fi
  if ! [[ "$n" =~ ^[1-9][0-9]*$ ]] || [ "$n" -ge 300 ]; then
    PREV_WHY="$not: GitHub lists ${n:-no} files on it, so they cannot all be checked"
    return 0
  fi
  while IFS=$'\t' read -r status file prev; do
    case "$status:$file" in
      modified:CHANGELOG.md | modified:docs/changelog.mdx | modified:docs/changelog-archive.mdx) continue ;;
    esac
    if { [ "$status" = added ] || [ "$status" = removed ]; } && [[ "$file" =~ $RECUT_ARCHIVE_RE ]]; then continue; fi
    if [ "$status" = removed ] && [[ "$file" =~ $RECUT_FRAGMENT_RE ]]; then continue; fi
    if [ "$status" = renamed ] && [[ "$file" =~ $RECUT_ARCHIVE_RE ]] && [[ "$prev" =~ $RECUT_ARCHIVE_RE ]]; then continue; fi
    PREV_WHY="$not: it changes $file ($status), which is not a changelog file"
    return 0
  done < <(tail -n +3 <<<"$raw")
  # T is on main's history: main is T or ahead of it.
  if ! raw=$("$GH" api "repos/$REPO/compare/$c...main" --jq .status); then
    PREV_WHY="whether tag v$v's commit is on main"
    return 1
  fi
  if [ "$raw" != ahead ] && [ "$raw" != identical ]; then
    PREV_WHY="$not: it is not on main's history (main compared with it: ${raw:-nothing})"
    return 0
  fi
  # The commit that made VERSION read <v>: the newest before T to change it.
  # commits?sha=T lists only T's own history, so it is T's ancestor by
  # construction, and on main because T is.
  if ! first=$("$GH" api "repos/$REPO/commits?sha=$c&path=VERSION&per_page=1" --jq 'first | .sha // ""'); then
    PREV_WHY="the commit that made VERSION read $v"
    return 1
  fi
  if ! [[ "$first" =~ $SHA_RE ]]; then
    PREV_WHY="$not: no commit before it changed VERSION"
    return 0
  fi
  if ! raw=$("$GH" api "repos/$REPO/git/commits/$first" --jq '([.parents[].sha] | join(" ")), (.message | split("\n")[0])'); then
    PREV_WHY="the commit that made VERSION read $v"
    return 1
  fi
  { IFS= read -r parents && IFS= read -r subject; } <<<"$raw"
  if ! [[ "$parents" =~ $SHA_RE ]] || ! release_subject "$v" "$subject"; then
    PREV_WHY="$not: ${first:0:12}, the last commit before it to change VERSION, is not a chore(release): v$v commit with one parent"
    return 0
  fi
  if ! at=$(version_at "$first") || ! before=$(version_at "$parents"); then
    PREV_WHY="VERSION at ${first:0:12}"
    return 1
  fi
  if [ "$at" != "$v" ] || [ "$before" = "$v" ]; then
    PREV_WHY="$not: ${first:0:12}, the last commit before it to change VERSION, did not make it read $v (VERSION there reads ${at:-nothing}, and in its parent ${before:-nothing})"
    return 0
  fi
  PREV_WHY=''
}

previous_facts() {
  local v raw newest parents tip at before
  PREV='' PREV_WHY=''
  npm_and_tags || return 1
  v=$NPM_LATEST raw=$TAG_REFS newest=$NEWEST_TAG
  PREV=$v
  # Every vX.Y.Z tag: v<latest> must be one, and none may be newer.
  if ! grep -qxF "refs/tags/v$v" <<<"$raw"; then
    PREV_WHY="npm's latest dorkos is $v, but there is no tag v$v"
    return 0
  fi
  if [ "$newest" != "$v" ]; then
    PREV_WHY="npm's latest dorkos is $v, but tag v$newest is newer"
    return 0
  fi
  if ! tag_commit "$v"; then
    PREV_WHY="tag v$v"
    return 1
  fi
  # The release commit R: the tag's commit, or the commit under the
  # cherry-picks of main above it (release_point in scripts/daily-release.sh;
  # release/* PRs merge rebase-only, so a pick after the cut lands on top and
  # the tag goes on it, as on v0.159.0).
  R=$T
  if release_point main; then
    parents=$RPARENTS
  elif [ $? -eq 1 ]; then
    PREV_WHY="tag v$v is at ${T:0:12}: $WHY"
    return 0
  else
    PREV_WHY="tag v$v's commit"
    return 1
  fi
  local is="tag v$v is at ${T:0:12}, which"
  [ "$R" = "$T" ] || is="tag v$v is at ${T:0:12}, on ${#ABOVE[@]} cherry-pick(s) of main above ${R:0:12}, which"
  if ! [[ "$parents" =~ $SHA_RE ]]; then
    PREV_WHY="$is has $(wc -w <<<"$parents" | tr -d ' ') parents, not the one a release commit has"
    return 0
  fi
  if ! at=$(version_at "$R") || ! before=$(version_at "$parents"); then
    PREV_WHY="VERSION at tag v$v"
    return 1
  fi
  if [ "$at" != "$v" ] || [ "$before" = "$v" ]; then
    PREV_WHY="$is is not the commit that made VERSION read $v (VERSION there reads ${at:-nothing}, and in its parent ${before:-nothing})"
    if [ "$at" = "$v" ]; then
      recut_facts "$v" "$R" || return 1
    fi
    [ -z "$PREV_WHY" ] || return 0
  fi
  if ! raw=$("$GH" api "repos/$REPO/git/matching-refs/heads/release/v$v" \
    --jq "[.[] | select(.ref == \"refs/heads/release/v$v\") | .object.sha] | first // \"\""); then
    PREV_WHY='release branches'
    return 1
  fi
  tip=$raw
  if [ -n "$tip" ] && [ "$tip" != "$T" ]; then
    PREV_WHY="tag v$v is at ${T:0:12}, not at the tip of release/v$v (${tip:0:12})"
  fi
  return 0
}

# rollback_for <inflight JSON>: the rollback facts `decide` reads (rollback_facts
# in scripts/daily-release.sh), or null. For ACTION=rollback, those of
# BAD_VERSION. For a cut or advance, only when release/vX.Y.Z waits to RESUME
# (no release PR, at a main commit) and Z > 0: those of X.Y.(Z-1), the version
# that branch rolls back if a rollback cut made it and stopped before its PR.
# `decide` takes it for that rollback only when they name the branch's commit
# as P_prev, so an ordinary cut's branch still RESUMEs. A failed read fails.
rollback_for() {
  local bad=${BAD_VERSION:-}
  if [ "${ACTION:-cut}" != rollback ]; then
    bad=$(jq -r 'select(. != null and .pr == "none" and .branchSha == .base) | .version | split(".")
      | map(tonumber) | select(.[2] > 0) | "\(.[0]).\(.[1]).\(.[2] - 1)"' <<<"$1") || return 1
    [ -n "$bad" ] || { echo null; return 0; }
  fi
  BAD_VERSION=$bad rollback_facts
}
