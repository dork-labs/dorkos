#!/usr/bin/env bash
# Fixture suite: a branch cut before the default branch last changed
# claude-code-review.yml is told to merge the default branch, not that it edits
# the reviewer (Dec 1; #4833 and #4825 were told the second).
#
# The `self-edit` step's run block is taken from the workflow and run against a
# throwaway repository, so the rows test the shipped text, not a copy.
#
#   bash scripts/test-review-behind-branch.sh
set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
wf=$repo_root/.github/workflows/claude-code-review.yml
pass=0 fail=0
check() { # name, expected, actual
  if [ "$2" = "$3" ]; then pass=$((pass + 1)); else
    fail=$((fail + 1)); printf 'FAIL  %s\n        expected: %s\n        actual:   %s\n' "$1" "$2" "$3" >&2
  fi
}
present() { grep -qF -- "$1" "$wf" && echo present || echo absent; }

# The wiring.
# shellcheck disable=SC2016 # literal workflow text
{
  check 'self-edit reads the PR head' present "$(present '          HEAD_SHA: ${{ github.event.pull_request.head.sha }}')"
  check 'the verify step reads own' present "$(present '          SELF_EDIT_OWN: ${{ steps.self-edit.outputs.own }}')"
  check 'own is asked from the merge base to the head' present \
    "$(present '            if git diff --quiet "$base" "$HEAD_SHA" -- "$WORKFLOW_PATH"; then own=no; else own=yes; fi')"
  check 'own is asked only for a 40-hex head' present "$(present '          if [[ "$HEAD_SHA" =~ ^[0-9a-f]{40}$ ]] &&')"
  check 'the behind-branch wording needs own=no' present "$(present '              if [ "${SELF_EDIT_OWN:-}" = no ]; then')"
  check 'the behind-branch wording says to merge' present "$(present 'Merge \`$DEFAULT_BRANCH\` into the branch (or rebase onto it) and push')"
  check 'the self-edit wording is kept for the rest' present "$(present 'This check is red because this pull request changes \`.github/workflows/claude-code-review.yml\`')"
}

# The step itself, run on a real history.
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
awk '/^        id: self-edit$/ {f = 1} f && /^        run: \|$/ {r = 1; next}
     r && /^      - name: |^      # / {exit} r {sub(/^          /, ""); print}' "$wf" >"$tmp/step.sh"
check 'the step body was found' yes "$([ -s "$tmp/step.sh" ] && grep -q 'own=unknown' "$tmp/step.sh" && echo yes || echo no)"

g() { git -C "$tmp/r" -c user.name=t -c user.email=t@t -c core.hooksPath=/dev/null "$@"; }
reset() {
  rm -rf "$tmp/r"; mkdir -p "$tmp/r/.github/workflows"
  git init -q -b main "$tmp/r"
  echo v1 >"$tmp/r/.github/workflows/claude-code-review.yml"; echo a >"$tmp/r/a.txt"
  g add -A; g commit -qm base
}
step() { # <head sha>: prints "edits own" for a checkout at the merge of head into main
  g update-ref refs/remotes/origin/main main
  g checkout -q --detach main; g merge -q --no-edit "$1" >/dev/null 2>&1
  : >"$tmp/out"
  (cd "$tmp/r" && DEFAULT_BRANCH=main WORKFLOW_PATH=.github/workflows/claude-code-review.yml GITHUB_OUTPUT=$tmp/out HEAD_SHA=$1 bash -eo pipefail "$tmp/step.sh" >/dev/null 2>&1)
  echo "$(sed -n 's/^edits=//p' "$tmp/out") $(sed -n 's/^own=//p' "$tmp/out")"
}

# Behind: the branch was cut, then main changed the workflow. The checkout
# (a stale test merge) still holds the old copy; the PR's own commits do not
# touch it.
reset
g checkout -q -b pr; echo b >"$tmp/r/a.txt"; g commit -qam 'pr work'; head=$(g rev-parse HEAD)
g checkout -q main; echo v2 >"$tmp/r/.github/workflows/claude-code-review.yml"; g commit -qam 'main changes the workflow'
g update-ref refs/remotes/origin/main main
g checkout -q --detach "$head"
: >"$tmp/out"
(cd "$tmp/r" && DEFAULT_BRANCH=main WORKFLOW_PATH=.github/workflows/claude-code-review.yml GITHUB_OUTPUT=$tmp/out HEAD_SHA=$head bash -eo pipefail "$tmp/step.sh" >/dev/null 2>&1)
check 'behind: the copy differs, the PR does not change it' 'yes no' \
  "$(sed -n 's/^edits=//p' "$tmp/out") $(sed -n 's/^own=//p' "$tmp/out")"

# The PR itself edits the workflow.
reset
g checkout -q -b pr; echo mine >"$tmp/r/.github/workflows/claude-code-review.yml"; g commit -qam 'pr edits it'
check 'the PR edits it: yes yes' 'yes yes' "$(step "$(g rev-parse pr)")"

# A head that is not a SHA: own stays unknown.
reset
g checkout -q -b pr; echo b >"$tmp/r/a.txt"; g commit -qam 'pr work'
g checkout -q main; g update-ref refs/remotes/origin/main main
: >"$tmp/out"
(cd "$tmp/r" && DEFAULT_BRANCH=main WORKFLOW_PATH=.github/workflows/claude-code-review.yml GITHUB_OUTPUT=$tmp/out HEAD_SHA=not-a-sha bash -eo pipefail "$tmp/step.sh" >/dev/null 2>&1)
check 'an unreadable head: own=unknown' unknown "$(sed -n 's/^own=//p' "$tmp/out")"
# A dash-led head is not a SHA: the 40-hex check keeps it out of git, and own
# stays unknown (t2d, #4864).
: >"$tmp/out"
(cd "$tmp/r" && DEFAULT_BRANCH=main WORKFLOW_PATH=.github/workflows/claude-code-review.yml GITHUB_OUTPUT=$tmp/out HEAD_SHA=--output=x bash -eo pipefail "$tmp/step.sh" >/dev/null 2>&1)
check 'a dash-led head: own=unknown' unknown "$(sed -n 's/^own=//p' "$tmp/out")"
# A name git would resolve (HEAD) is not a SHA either. Only the 40-hex check
# keeps it out, so this is the row that fails without that check.
: >"$tmp/out"
(cd "$tmp/r" && DEFAULT_BRANCH=main WORKFLOW_PATH=.github/workflows/claude-code-review.yml GITHUB_OUTPUT=$tmp/out HEAD_SHA=HEAD bash -eo pipefail "$tmp/step.sh" >/dev/null 2>&1)
check 'a ref name as head: own=unknown' unknown "$(sed -n 's/^own=//p' "$tmp/out")"

echo "review-behind-branch fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
