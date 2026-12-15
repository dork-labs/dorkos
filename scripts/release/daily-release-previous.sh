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
# hand lands on main. A release by hand may instead tag a later commit on main
# while VERSION still reads <latest> there (later_hand_tag). When
# release/v<latest> exists, the tag must also be at its tip, as the surfaces
# and back-merge steps require (release_commit).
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

# later_hand_tag <v>: for a tag at T whose VERSION, and its parent's, read <v>.
# A release by hand may tag a later main commit than its `chore(release)` one:
# v0.153.3 is on #5710, a changelog fix that merged after the release commit
# #5688, and release tags cannot move. That stands for "that release's commit"
# only when T is on main and the newest commit at or before T that changed
# VERSION, R, made it read <v> (one parent, <v> there, something else in its
# parent): so VERSION read <v>, unchanged, from R to T. Sets PREV_WHY when it
# does not hold; a read that fails returns 1 with PREV_WHY naming it.
later_hand_tag() {
  local v=$1 status r parents at before
  if ! status=$("$GH" api "repos/$REPO/compare/main...$T" --jq .status); then
    PREV_WHY="tag v$v on main"
    return 1
  fi
  if [ "$status" != behind ] && [ "$status" != identical ]; then
    PREV_WHY="tag v$v is at ${T:0:12}, which is not on main, and VERSION already read $v in its parent"
    return 0
  fi
  if ! r=$("$GH" api "repos/$REPO/commits?sha=$T&path=VERSION&per_page=1" --jq '.[0].sha // ""') ||
    ! [[ "$r" =~ $SHA_RE ]]; then
    PREV_WHY="the commit that made VERSION read $v"
    return 1
  fi
  if ! parents=$("$GH" api "repos/$REPO/git/commits/$r" --jq '[.parents[].sha] | join(" ")'); then
    PREV_WHY="the commit that made VERSION read $v"
    return 1
  fi
  if ! [[ "$parents" =~ $SHA_RE ]]; then
    PREV_WHY="tag v$v is at ${T:0:12}, and VERSION last changed at ${r:0:12}, which has $(wc -w <<<"$parents" | tr -d ' ') parents, not the one a release commit has"
    return 0
  fi
  if ! at=$(version_at "$r") || ! before=$(version_at "$parents"); then
    PREV_WHY="VERSION at the commit that made it read $v"
    return 1
  fi
  if [ "$at" != "$v" ] || [ "$before" = "$v" ]; then
    PREV_WHY="tag v$v is at ${T:0:12}, and VERSION last changed at ${r:0:12}, which is not the commit that made VERSION read $v (VERSION there reads ${at:-nothing}, and in its parent ${before:-nothing})"
  fi
  return 0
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
  if ! parents=$("$GH" api "repos/$REPO/git/commits/$T" --jq '[.parents[].sha] | join(" ")'); then
    PREV_WHY="tag v$v's commit"
    return 1
  fi
  if ! [[ "$parents" =~ $SHA_RE ]]; then
    PREV_WHY="tag v$v is at ${T:0:12}, which has $(wc -w <<<"$parents" | tr -d ' ') parents, not the one a release commit has"
    return 0
  fi
  if ! at=$(version_at "$T") || ! before=$(version_at "$parents"); then
    PREV_WHY="VERSION at tag v$v"
    return 1
  fi
  if [ "$at" != "$v" ]; then
    PREV_WHY="tag v$v is at ${T:0:12}, which is not the commit that made VERSION read $v (VERSION there reads ${at:-nothing}, and in its parent ${before:-nothing})"
    return 0
  fi
  if [ "$before" = "$v" ]; then
    later_hand_tag "$v" || return 1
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
