#!/usr/bin/env bash
# review-release-pr-trust.sh — is this pull request one of the daily release's
# own two bot PRs, whose cloud review may run its helper unrestricted?
#
#   scripts/ci/review-release-pr-trust.sh <author> <head-repo> <repo> <base-ref> <head-ref>
#
# Prints exactly `true` or `false` and exits 0. Wrong usage prints `false` and
# exits 2. The caller (.github/workflows/claude-code-review.yml, "Decide
# whether this is a release bot PR") treats anything but `true` as `false`.
#
# WHY. anthropics/claude-code-action's `restrict_untrusted_prs` (on by default)
# denies `Bash(bash:*)` and the like on a PR whose AUTHOR it cannot confirm has
# write access, and it never trusts a `[bot]` author
# (src/github/validation/untrusted-pr.ts, isPrAuthorTrusted). The reviewer's one
# Bash grant is `bash <runner.temp>/trusted/review-gh.sh`, so on a PR opened by
# the dorkos-merge-tail app every helper call is denied, no verdict is posted,
# the review check is red and pr-gates waits for a hand sign. Measured on the
# v0.154.0 release PR #5730 (run 49688539432) and its back-merge #5732 (run
# 49701313652): permission_denials_count 3 and 4, no verdict.
#
# THE RULE. `true` only when ALL of these hold, and `false` otherwise:
#   1. the PR author is exactly `dorkos-merge-tail[bot]` (only workflows that
#      hold the app key, all of them main's own, can open a PR as it);
#   2. the head repository is non-empty and exactly <repo> (never a fork);
#   3. EITHER (a) the base is `release/v<X.Y.Z>` and the head is
#      `release-commit/v<X.Y.Z>`, the same version (the release commit PR,
#      whose contents scripts/ci/release-branch-contents.sh limits to release
#      files), OR (b) the base is `main` and the head is
#      `release-backmerge/v<X.Y.Z>` (the back-merge, which merge-tail's a-d
#      proof and release-window rule 2 constrain).
# Every pattern is anchored at both ends; X.Y.Z has no leading zeros.
#
# Run from the DEFAULT BRANCH's copy by the review workflow, never the PR's.
# Pinned by scripts/test-review-release-pr-trust.sh.

set -uo pipefail

if [ "$#" -ne 5 ]; then
  echo "usage: $0 <author> <head-repo> <repo> <base-ref> <head-ref>" >&2
  echo false
  exit 2
fi

author=$1 head_repo=$2 repo=$3 base_ref=$4 head_ref=$5
semver='(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)'

verdict() { echo "$1"; exit 0; }

[ "$author" = 'dorkos-merge-tail[bot]' ] || verdict false
[ -n "$repo" ] && [ "$head_repo" = "$repo" ] || verdict false

# (a) the release commit PR into its own release branch, same version.
if [[ "$base_ref" =~ ^release/v${semver}$ ]]; then
  base_version=${base_ref#release/v}
  if [[ "$head_ref" =~ ^release-commit/v${semver}$ ]] &&
    [ "${head_ref#release-commit/v}" = "$base_version" ]; then
    verdict true
  fi
  verdict false
fi

# (b) the back-merge into main.
if [ "$base_ref" = main ] && [[ "$head_ref" =~ ^release-backmerge/v${semver}$ ]]; then
  verdict true
fi

verdict false
