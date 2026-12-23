#!/usr/bin/env bash
# Fixture suite for scripts/check-merge-wording.sh, the guard that keeps
# retired merge wording out of live docs and instructions.
#
# A guard nobody has watched fail is not known to work, and this one leans on
# judgment a plain grep lacks: "re-arm" is retired about PRs and ordinary about
# timers, arm-door.sh still runs while arm-door.yml is gone, and the
# `security-reviewed` label is live data in code but a false gate in prose. So
# every rule is pinned both ways: red on the retired use, green on its live
# neighbour.
#
# Every case builds a throwaway git repository under a temp dir and points the
# guard at it with ROOT, because the guard's file list comes from
# `git ls-files`. Each tree gets this checkout's real allowlist, so the
# history exemptions are tested as shipped.
#
#   bash scripts/test-check-merge-wording.sh
#   CHECK=/path/to/other.sh bash scripts/test-check-merge-wording.sh

# shellcheck disable=SC2016 # the backticks in fixture text are literal Markdown
set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
CHECK="${CHECK:-$repo_root/scripts/check-merge-wording.sh}"
ALLOWLIST="$repo_root/scripts/merge-wording/allowlist.txt"

export GIT_CONFIG_GLOBAL=/dev/null
export GIT_CONFIG_SYSTEM=/dev/null

pass=0
fail=0

# Build a throwaway repo, run the guard, assert on the exit code.
#   $1 case name   $2 expected exit (0 green, 1 red, 2 refused)
#   $3 path to write   $4 its contents   $5.. empty files to add beside it
# A red case must also name the seeded file: exit 1 alone could be the guard's
# own crash.
run_case() {
  local name="$1" want="$2" path="$3" body="$4"
  shift 4
  local tmp out got
  tmp=$(mktemp -d)
  git -C "$tmp" init -q
  mkdir -p "$tmp/scripts/merge-wording" "$tmp/$(dirname "$path")"
  cp "$ALLOWLIST" "$tmp/scripts/merge-wording/allowlist.txt"
  [ -z "${ALLOWLIST_BODY:-}" ] || printf '%s\n' "$ALLOWLIST_BODY" >"$tmp/scripts/merge-wording/allowlist.txt"
  # One clean scanned file, so a case whose only file is exempt still clears
  # the scan floor and tests the exemption, not the floor.
  mkdir -p "$tmp/docs" && printf 'Nothing retired here.\n' >"$tmp/docs/filler.md"
  printf '%s\n' "$body" >"$tmp/$path"
  local extra
  for extra in "$@"; do
    mkdir -p "$tmp/$(dirname "$extra")"
    : >"$tmp/$extra"
  done
  git -C "$tmp" add -A
  out=$(ROOT="$tmp" MIN_FILES="${MIN_FILES:-1}" bash "$CHECK" 2>&1)
  got=$?
  if [ "$want" -eq 1 ] && [ "$got" -eq 1 ] && ! grep -qF "  $path:" <<<"$out"; then
    got="1, without naming $path"
  fi
  if [ "$got" = "$want" ]; then
    pass=$((pass + 1))
    printf 'ok   %s (exit %s)\n' "$name" "$got"
  else
    fail=$((fail + 1))
    printf 'FAIL %s: wanted exit %s, got %s\n%s\n' "$name" "$want" "$got" "$out"
  fi
  rm -rf "$tmp"
}

echo "== the retired arming machinery =="
run_case 'a skill names the local arm script' 1 '.agents/skills/x/SKILL.md' \
  'Arm the PR with `.temp/coord/arm.sh` once the proof is in.'
run_case 'alarm.sh and charm.sh are not arm.sh' 0 'docs/x.md' \
  'Run scripts/main-red-alarm.sh, then charm.sh. Farm it out.'
run_case 'arm-door.yml is retired even while arm-door.sh runs' 1 'contributing/x.md' \
  'arm-door.yml takes the PR back out of the queue.' 'scripts/arm-door.sh'
run_case 'arm-door with no script left is retired' 1 '.github/workflows/x.yml' \
  '# arm-door checks the label first.'
run_case 'arm-door names the script while it runs' 0 '.github/workflows/x.yml' \
  "# arm-door's verdict (scripts/arm-door.sh) decides." 'scripts/arm-door.sh'
run_case 'a path to should-arm-automerge.sh passes while it runs' 0 '.github/workflows/x.yml' \
  '# scripts/should-arm-automerge.sh decides what a repeat is.' 'scripts/should-arm-automerge.sh'
run_case 'should-arm-automerge with no script left is retired' 1 'contributing/x.md' \
  'Run scripts/should-arm-automerge.sh before you arm.'
run_case 'a deleted sibling script is not covered by a live one' 1 'contributing/x.md' \
  'scripts/should-arm-automerge-input.sh builds the payload.' 'scripts/should-arm-automerge.sh'
run_case "merge-tail's arming is retired" 1 'scripts/x.sh' \
  "# merge-tail's arming picks it up within the hour."
run_case 'merge-tail.yml near ARMING is retired' 1 '.github/workflows/x.yml' \
  '# a red here blocks `merge-tail.yml` from ARMING auto-merge'
run_case 'arming near merge-tail, the other order, is retired' 1 'contributing/x.md' \
  'Nothing is armed until merge-tail sees it green.'
run_case 'the merge-tail App name alone passes' 0 '.github/workflows/x.yml' \
  '# WHOSE KEY: the `dorkos-merge-tail` GitHub App, as in queue-reentry.yml.'
run_case 'a recorded job id is not the verb' 0 'packages/ci-steward/src/x.ts' \
  ' * whole population. `wf.merge-tail.arm` and `wf.check-evals.structural` are of that shape'
run_case 'merge-tail and arm in different sentences pass' 0 'contributing/x.md' \
  'The merge-tail App mints the token. Arm nothing.'
run_case 'the arm script is retired' 1 '.github/workflows/x.yml' \
  '# the arm script refuses a held PR'
run_case 'the arm script as history carries the marker' 0 'contributing/x.md' \
  'The old arm script refused it. <!-- merge-wording-allow: history -->'
run_case 'an army of scripts is not the arm script' 0 'contributing/x.md' \
  'An army script and a farm script are unrelated.'

echo ""
echo "== re-arm, never arm, arm your PR =="
run_case 're-arm after an ejection is retired' 1 '.dork/HEARTBEAT.md' \
  '- [ ] My open PRs, and red required checks on `main`: re-arm once, rerun once, or fix.'
run_case 'never arm a PR by hand is retired' 1 'AGENTS.md' \
  'Never arm a PR by hand.'
run_case 'arm your own PR is retired' 1 'CONTRIBUTING.md' \
  'When the checks are green, arm your own PR.'
run_case 're-arming a timer is not about PRs' 0 'contributing/x.md' \
  'The watcher re-arms every second until the folder appears.'
run_case 'a PR word in another sentence does not count' 0 'contributing/x.md' \
  'The deadline re-arms up to a ceiling. A merge is unrelated here.'
run_case 'product code re-arms beside a queue' 0 'apps/server/src/x.ts' \
  '// Re-arm the drain timer so the queue keeps moving.'
run_case 'product docs are still read' 1 'apps/server/README.md' \
  'Re-arm the PR after an ejection.'
run_case 'a hand arm is still a term in the PR skill' 0 '.agents/skills/creating-pull-requests/SKILL.md' \
  'A hand arm without --match-head-commit can merge a newer head.'

echo ""
echo "== holds that wait on Security or review =="
run_case 'hold until Security signs is retired' 1 'contributing/x.md' \
  'Add `hold` and hold until Security signs.'
run_case 'hold for review is retired' 1 '.agents/skills/x/SKILL.md' \
  'Open it with --hold and hold for review.'
run_case 'a hold reason waiting on Security is retired' 1 'scripts/x.sh' \
  '# then comment "hold: waiting on Security" on the PR'
run_case 'the hold label, --hold, not-held and MERGE_FREEZE stay' 0 'contributing/x.md' \
  'Use `--hold "ships with the release"`; the not-held check and MERGE_FREEZE stop merges, and `gh pr merge --auto` queues one.'

echo ""
echo "== the security-reviewed label =="
run_case 'security-reviewed as a gate in prose is retired' 1 'contributing/x.md' \
  'A PR merges once Security adds `security-reviewed`.'
run_case 'security-reviewed said not to be a sign-off passes' 0 'contributing/x.md' \
  'A `security-reviewed` label alone is not a sign-off.'
run_case 'a negation before the label passes' 0 'contributing/x.md' \
  'Note that `security-reviewed` is only a note.'
run_case 'a negation in the next sentence does not count' 1 'contributing/x.md' \
  'A PR merges once Security adds `security-reviewed`. Do not push after.'
run_case 'a negation far from the label does not count' 1 'contributing/x.md' \
  'A PR merges once Security adds `security-reviewed`, and the queue then picks it up without anyone, not even you.'
run_case 'security-reviewed as data in code passes' 0 '.github/workflows/x.yml' \
  "    if: contains(fromJSON('[\"hold\", \"security-reviewed\"]'), github.event.label.name)"

echo ""
echo "== the PM waiver =="
run_case 'the PM waiver is retired' 1 'contributing/x.md' \
  'Ask the PM for a waiver: the PM waiver lifts the gate.'
run_case 'a waiver file is retired' 1 '.agents/skills/x/SKILL.md' \
  'Add the PR to the waiver file.'

echo ""
echo "== exemptions =="
run_case 'the marker exempts its line' 0 'contributing/x.md' \
  '`arm.sh` is retired. <!-- merge-wording-allow: states the rule -->'
run_case 'the marker exempts only its own line' 1 'contributing/x.md' \
  "$(printf '%s\n%s' '`arm.sh` is retired. <!-- merge-wording-allow: states the rule -->' 'Then run arm.sh.')"
run_case 'the ledger is history' 0 'ci/ledger/261201-000000-x.md' \
  'Every PR is armed by .temp/coord/arm.sh after its proof.'
run_case 'the changelog is history' 0 'changelog/unreleased/x.md' \
  'arm-door.yml now names the missing label.'
run_case 'a file type it does not read is skipped' 0 'apps/client/src/x.tsx' \
  '// arm.sh'

echo ""
echo "== paths git would quote =="
run_case 'a path with a space is named as it is' 1 'docs/merge notes/x.md' \
  'Arm the PR with arm.sh.'
run_case 'a non-ASCII path is named as it is' 1 'docs/café.md' \
  'Arm the PR with arm.sh.'
run_case 'a path with a colon is named as it is' 1 'docs/a:b.md' \
  'Arm the PR with arm.sh.'

echo ""
echo "== the guard refuses to pass on nothing =="
ALLOWLIST_BODY='docs/**' run_case 'an allowlist entry without a reason is refused' 2 'README.md' \
  'Clean.'
MIN_FILES=50 run_case 'a scan under the floor is refused' 2 'README.md' \
  'Clean.'
run_case 'clean prose passes' 0 'README.md' \
  'Open the PR with scripts/open-pr.sh; it merges itself once every required check is green.'

echo ""
printf '%s passed, %s failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ] || exit 1
