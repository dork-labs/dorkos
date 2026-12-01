# shellcheck shell=bash
# daily-release-rebackmerge.sh — the daily release's REBACKMERGE step (DOR-5574).
# Sourced by scripts/daily-release.sh for its `rebackmerge` subcommand, never
# run on its own: it uses that file's helpers and settings (GH, REPO, SEMVER,
# BACKMERGE_REF, backmerge_prs, backmerge_mergeable, needs_hand, err).
#
#   APP_TOKEN=<merge-tail app token> scripts/daily-release.sh rebackmerge <version>
#
# THE GAP. A back-merge PR waits in the merge queue with auto-merge on. When
# main changes a line it changes, the PR conflicts, and backmerge.ts only
# reuses an identical branch, never moves one. So `decide` says REBACKMERGE,
# and the advance job runs this with a token that can write pull requests and
# contents. It re-reads everything first, then:
#
#   1. Lists the PRs into main from release-backmerge/v<version> (backmerge_prs).
#      <version> is the plan's in-flight version, checked as X.Y.Z; it is never
#      read from a PR's title or branch. A PR counts only when its head ref is
#      exactly that branch, its head repository is this repository, and the
#      merge-tail app (BACKMERGE_AUTHOR) opened it. No comment is read.
#   2. A merged one, or no open one: nothing to do.
#   3. The open one must still be CONFLICTING (backmerge_mergeable re-reads it
#      and checks its head ref again); MERGEABLE or UNKNOWN: nothing to do.
#   4. THE CAP: when two or more such PRs are already closed unmerged, it
#      closes nothing, opens (or keeps) "Release back-merge vX.Y.Z needs a
#      hand", the issue the back-merge step's own refusals open, and fails.
#   5. Closes that PR with REBACKMERGE_COMMENT, then deletes exactly
#      refs/heads/release-backmerge/v<version>. Nothing else is written: never
#      main, release/* or a tag. The next run sees no back-merge PR, decides
#      BACKMERGE, and picks the release commit onto main's new tip; a conflict
#      there opens the same issue.
#
# The comment and every issue reason are fixed text; only the version and PR
# numbers are put in them.
# Exit 0: closed and deleted, or nothing to do. 1: refused (its issue is open).
# 2: usage, or APP_TOKEN is not set.
# Fixtures: scripts/test-daily-release-rebackmerge.sh.

# rebackmerge_comment <version>: the fixed comment the close posts.
rebackmerge_comment() {
  printf 'daily-release closed this back-merge PR because it conflicts with main. It deletes release-backmerge/v%s next; the next run picks the release commit v%s onto the new tip of main and opens a new back-merge PR.' "$1" "$1"
}

rebackmerge() {
  local v=$1 branch="release-backmerge/v$1" title="Release back-merge v$1 needs a hand" raw n s app m
  local open=() merged=0 closed=0
  [[ "$v" =~ $SEMVER ]] && [[ "$branch" =~ $BACKMERGE_REF ]] || err "the version is not X.Y.Z"
  [ -n "${APP_TOKEN:-}" ] || err "APP_TOKEN is not set"
  raw=$(GH_TOKEN=$APP_TOKEN backmerge_prs "$v") || needs_hand "$title" "the back-merge PRs for v$v could not be read"
  while read -r n s app; do
    [ -n "${n:-}" ] || continue
    if ! [[ "$n" =~ ^[1-9][0-9]*$ ]] || ! [[ "$s" =~ ^(open|merged|closed)$ ]] || ! [[ "$app" =~ ^(true|false)$ ]]; then
      needs_hand "$title" "the back-merge PRs for v$v could not be read"
    fi
    # Only the app's own PRs are closed or counted.
    [ "$app" = true ] || continue
    case "$s" in
      open) open+=("$n") ;;
      merged) merged=$((merged + 1)) ;;
      closed) closed=$((closed + 1)) ;;
    esac
  done <<<"$raw"
  if [ "$merged" -gt 0 ]; then
    echo "A back-merge PR for v$v is merged: nothing to close."
    return 0
  fi
  if [ "${#open[@]}" -eq 0 ]; then
    echo "No open back-merge PR for v$v: nothing to close. The next run back-merges."
    return 0
  fi
  [ "${#open[@]}" -eq 1 ] || needs_hand "$title" "more than one back-merge PR for v$v is open"
  n=${open[0]}
  m=$(GH_TOKEN=$APP_TOKEN backmerge_mergeable "$n" "$v") ||
    needs_hand "$title" "the back-merge PR #$n for v$v could not be read, or its head is not release-backmerge/v$v in this repository"
  if [ "$m" != CONFLICTING ]; then
    echo "The back-merge PR #$n for v$v is $m, not CONFLICTING: nothing to close."
    return 0
  fi
  if [ "$closed" -ge 2 ]; then
    needs_hand "$title" "the back-merge PR #$n for v$v conflicts with main, and two or more earlier back-merge PRs for v$v were already closed, so this step closes no more of them"
  fi
  GH_TOKEN=$APP_TOKEN "$GH" pr close "$n" --repo "$REPO" --comment "$(rebackmerge_comment "$v")" ||
    needs_hand "$title" "the back-merge PR #$n for v$v conflicts with main, but it could not be closed"
  echo "Closed the back-merge PR #$n for v$v: it conflicts with main."
  GH_TOKEN=$APP_TOKEN "$GH" api --method DELETE "repos/$REPO/git/refs/heads/$branch" >/dev/null ||
    needs_hand "$title" "the back-merge PR #$n for v$v is closed, but release-backmerge/v$v could not be deleted"
  echo "Deleted release-backmerge/v$v. The next run back-merges onto the new tip of main."
}
