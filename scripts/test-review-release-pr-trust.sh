#!/usr/bin/env bash
# Fixture suite for scripts/ci/review-release-pr-trust.sh: which pull requests
# the cloud review runs with `restrict_untrusted_prs: false`. Each case pins one
# way in, or one near miss that must stay restricted. It also pins the review
# workflow's wiring of that answer, so the exception cannot quietly widen.
#
#   bash scripts/test-review-release-pr-trust.sh
#   TRUST=/path/to/other.sh bash scripts/test-review-release-pr-trust.sh

set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
trust=${TRUST:-$repo_root/scripts/ci/review-release-pr-trust.sh}
workflow=${REVIEW_WORKFLOW:-$repo_root/.github/workflows/claude-code-review.yml}
pass=0
fail=0

bot='dorkos-merge-tail[bot]'
repo='dork-labs/dorkos'

# expect <name> <want> <author> <head-repo> <repo> <base> <head>
expect() {
  local name=$1 want=$2 got
  shift 2
  got=$(bash "$trust" "$@" 2>/dev/null)
  if [ "$got" = "$want" ]; then
    pass=$((pass + 1))
  else
    fail=$((fail + 1))
    printf 'FAIL  %-70s want %s got %s\n' "$name" "$want" "$got"
  fi
}

# ── the two release PRs, as #5730 and #5732 were ──────────────────────────────
expect 'release commit PR (#5730)' true "$bot" "$repo" "$repo" release/v0.154.0 release-commit/v0.154.0
expect 'back-merge PR into main (#5732)' true "$bot" "$repo" "$repo" main release-backmerge/v0.154.0
expect 'release commit PR, zero components' true "$bot" "$repo" "$repo" release/v0.0.0 release-commit/v0.0.0
expect 'back-merge PR, large version' true "$bot" "$repo" "$repo" main release-backmerge/v12.345.6789

# ── the author must be exactly the merge-tail app ─────────────────────────────
expect 'a human author' false dorian "$repo" "$repo" main release-backmerge/v0.154.0
expect 'dependabot' false 'dependabot[bot]' "$repo" "$repo" main release-backmerge/v0.154.0
expect 'the app login without [bot]' false dorkos-merge-tail "$repo" "$repo" main release-backmerge/v0.154.0
expect 'the GraphQL spelling app/...' false app/dorkos-merge-tail "$repo" "$repo" main release-backmerge/v0.154.0
expect 'a different case' false 'DorkOS-merge-tail[bot]' "$repo" "$repo" main release-backmerge/v0.154.0
expect 'a lookalike prefix' false 'dorkos-merge-tail[bot]x' "$repo" "$repo" main release-backmerge/v0.154.0
expect 'a lookalike suffix' false 'xdorkos-merge-tail[bot]' "$repo" "$repo" main release-backmerge/v0.154.0
expect 'an empty author' false '' "$repo" "$repo" main release-backmerge/v0.154.0

# ── never a fork ──────────────────────────────────────────────────────────────
expect 'a fork head' false "$bot" 'someone/dorkos' "$repo" main release-backmerge/v0.154.0
expect 'an empty head repo' false "$bot" '' "$repo" main release-backmerge/v0.154.0
expect 'empty repo and head repo' false "$bot" '' '' main release-backmerge/v0.154.0

# ── (a) release commit: same version, exact names ─────────────────────────────
expect 'release commit, versions differ' false "$bot" "$repo" "$repo" release/v0.154.0 release-commit/v0.154.1
expect 'release commit into main' false "$bot" "$repo" "$repo" main release-commit/v0.154.0
expect 'back-merge head into a release branch' false "$bot" "$repo" "$repo" release/v0.154.0 release-backmerge/v0.154.0
expect 'any other head into a release branch' false "$bot" "$repo" "$repo" release/v0.154.0 fix/something
expect 'release commit, leading zero' false "$bot" "$repo" "$repo" release/v0.0154.0 release-commit/v0.0154.0
expect 'release commit, no v' false "$bot" "$repo" "$repo" release/0.154.0 release-commit/0.154.0
expect 'release commit, prerelease suffix' false "$bot" "$repo" "$repo" release/v0.154.0-rc.1 release-commit/v0.154.0-rc.1
expect 'release commit, two components' false "$bot" "$repo" "$repo" release/v0.154 release-commit/v0.154
expect 'release commit, trailing text on head' false "$bot" "$repo" "$repo" release/v0.154.0 release-commit/v0.154.0x
expect 'release commit, prefix on head' false "$bot" "$repo" "$repo" release/v0.154.0 xrelease-commit/v0.154.0
expect 'release commit, nested head' false "$bot" "$repo" "$repo" release/v0.154.0 a/release-commit/v0.154.0
expect 'release commit, trailing text on base' false "$bot" "$repo" "$repo" release/v0.154.0/x release-commit/v0.154.0
expect 'release commit, regex dot is literal' false "$bot" "$repo" "$repo" release/v0x154x0 release-commit/v0x154x0
expect 'release commit, newline in head' false "$bot" "$repo" "$repo" release/v0.154.0 "release-commit/v0.154.0
x"

# ── (b) back-merge: into main only, exact names ───────────────────────────────
expect 'back-merge into another branch' false "$bot" "$repo" "$repo" develop release-backmerge/v0.154.0
expect 'back-merge into mainx' false "$bot" "$repo" "$repo" mainx release-backmerge/v0.154.0
expect 'back-merge, refs/heads/main' false "$bot" "$repo" "$repo" refs/heads/main release-backmerge/v0.154.0
expect 'any other head into main' false "$bot" "$repo" "$repo" main auto-revert/0123456789ab
expect 'back-merge, leading zero' false "$bot" "$repo" "$repo" main release-backmerge/v01.2.3
expect 'back-merge, trailing text' false "$bot" "$repo" "$repo" main release-backmerge/v0.154.0-fix
expect 'back-merge, nested' false "$bot" "$repo" "$repo" main x/release-backmerge/v0.154.0
expect 'back-merge, newline' false "$bot" "$repo" "$repo" main "release-backmerge/v0.154.0
x"

# ── wrong usage is false, and says so ─────────────────────────────────────────
got=$(bash "$trust" "$bot" "$repo" "$repo" main 2>/dev/null)
rc=$?
if [ "$got" = false ] && [ "$rc" -eq 2 ]; then pass=$((pass + 1)); else
  fail=$((fail + 1))
  printf 'FAIL  %-70s want false/2 got %s/%s\n' 'four arguments' "$got" "$rc"
fi

# ── the workflow's wiring ─────────────────────────────────────────────────────
# The exception is only as narrow as the inputs handed to the script and the
# expression that reads its answer, so both are pinned here verbatim.
presence() { case "$2" in *"$1"*) echo present ;; *) echo absent ;; esac; }
check() { # check <name> <want> <got>
  if [ "$2" = "$3" ]; then pass=$((pass + 1)); else
    fail=$((fail + 1))
    printf 'FAIL  %-70s want %s got %s\n' "$1" "$2" "$3"
  fi
}
workflow_text=$(cat "$workflow")

# shellcheck disable=SC2016
check 'workflow: the decision step reads only the event payload' present \
  "$(presence "$(printf '%s\n' \
    '      - name: Decide whether this is a release bot PR' \
    '        id: release-pr' \
    "        if: github.event_name == 'pull_request'" \
    '        env:' \
    '          PR_AUTHOR: ${{ github.event.pull_request.user.login }}' \
    '          HEAD_REPO: ${{ github.event.pull_request.head.repo.full_name }}' \
    '          REPO: ${{ github.repository }}' \
    '          BASE_REF: ${{ github.event.pull_request.base.ref }}' \
    '          HEAD_REF: ${{ github.event.pull_request.head.ref }}')" "$workflow_text")"
# shellcheck disable=SC2016
check "workflow: the script comes from the default branch's copy" present \
  "$(presence 'git show "origin/$DEFAULT_BRANCH:scripts/ci/review-release-pr-trust.sh" >"$decider"' "$workflow_text")"
# shellcheck disable=SC2016
check 'workflow: only the exact word true lifts the restriction' present \
  "$(presence 'case "$answer" in true) trusted=true ;; *) trusted=false ;; esac' "$workflow_text")"
# shellcheck disable=SC2016
check 'workflow: the input defaults to restricted' 1 \
  "$(grep -cF "          restrict_untrusted_prs: &review-restrict \${{ steps.release-pr.outputs.trusted_release_pr == 'true' && 'false' || 'true' }}" "$workflow")"
check 'workflow: restrict_untrusted_prs is set on the two attempts only' 2 \
  "$(grep -c '^ *restrict_untrusted_prs:' "$workflow")"
check 'workflow: the second attempt aliases it' 1 \
  "$(grep -c '^          restrict_untrusted_prs: \*review-restrict$' "$workflow")"

echo
echo "review-release-pr-trust fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ] || exit 1
