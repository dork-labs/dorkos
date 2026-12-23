#!/usr/bin/env bash
# The single-quoted jq programs below name jq variables ($p, $x), not shell ones.
# shellcheck disable=SC2016
# Fixture suite for scripts/release-gate.sh (DOR-5123). `decide` is pure; `facts`
# runs against a stubbed `gh` (GH=...) that answers from fixture files and logs
# every call. Needs bash and jq.
#
#   bash scripts/test-release-gate.sh
set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SCRIPT=$repo_root/scripts/release-gate.sh
tmp=$(mktemp -d -t release-gate-test.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
pass=0
fail=0
P=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
X=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
H=cccccccccccccccccccccccccccccccccccccccc
Q=dddddddddddddddddddddddddddddddddddddddd
# Rule 4: W (#41) then P (#42) since the previous release, whose release commit
# R (tag v0.149.0) sits on V; HW and HP are the PRs' merged heads.
R=eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee
W=ffffffffffffffffffffffffffffffffffffffff
V=9999999999999999999999999999999999999999
HP=1212121212121212121212121212121212121212
HW=3434343434343434343434343434343434343434
# Picks: the release branch's tip T (the release commit), a pick K of main's
# squash M (#47, merged after P from head HM).
T=7777777777777777777777777777777777777777
K=5656565656565656565656565656565656565656
M=7878787878787878787878787878787878787878
HM=8989898989898989898989898989898989898989
# S: release v0.148.0's tagged commit, for a rollback that reuses its GO.
S=1313131313131313131313131313131313131313
export RELEASE_GATE_RETRY_SLEEP=0
# main's ids of pr-gates, not-held and release-window: the repository's own
# copy and organization ruleset 28474099's (required-workflow-runs.jq).
RW=$(jq -nc -L "$repo_root/.github/scripts" 'include "required-workflow-runs"; required_workflows')

out=""
rc=0
check() {
  if [ "$2" = "$3" ]; then
    pass=$((pass + 1))
  else
    fail=$((fail + 1))
    printf 'FAIL  %s\n        expected: %s\n        actual:   %s\n' "$1" "$2" "$3" >&2
  fi
}
# Base facts: P (#42) then X then H on main, a green push run of browser-test
# on P, both required contexts green in P's merge-queue build (suite 7), and
# QA's GO for v0.150.0 at P.
d() {
  jq -n --arg p "$P" --arg x "$X" --arg h "$H" --argjson rw "$RW" '{
    version: "0.150.0", p: $p, mainHead: $h, unreadable: [],
    compare: {status: "ahead", ahead_by: 2, behind_by: 0, commits: [
      {sha: $x, parents: [$p], message: "fix(y): another thing (#43)"},
      {sha: $h, parents: [$x], message: "feat(z): more (#44)\n\nmentions #42 in passing"}]},
    pSubject: "fix(x): a thing (#42)", pr: 42, revertPrOpen: false,
    fullRuns: {workflows: ["browser-test.yml"], events: ["push", "schedule"], runs: [
      {workflow: "browser-test.yml", id: 10, event: "push", status: "completed", conclusion: "success",
       head_sha: $p, head_branch: "main", created_at: "2026-11-23T10:00:00Z"}]},
    required: ["typecheck", "browser-test"],
    checkRuns: [
      {id: 100, name: "typecheck", status: "completed", conclusion: "success", app_id: 15368, suite: 7},
      {id: 101, name: "browser-test", status: "completed", conclusion: "success", app_id: 15368, suite: 7}],
    suites: [{id: 7, head_branch: "gh-readonly-queue/main/pr-42-1234", app_id: 15368},
             {id: 8, head_branch: "main", app_id: 15368},
             {id: 9, head_branch: "gh-readonly-queue/main/pr-42-1234", app_id: 15368},
             {id: 10, head_branch: "gh-readonly-queue/main/pr-42-1234", app_id: 15368}],
    requiredWorkflows: $rw, queueRuns: [{id: 50, suite: 7, workflow_id: 321}],
    security: {previous: "0.149.0", base: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", releaseOk: null, tooMany: 0,
      qaGo: {issue: 3, comment: "comment 301", version: "0.150.0", p: $p},
      merges: [{sha: $p, pr: 42, head: "1212121212121212121212121212121212121212", backmerge: false, gates: "pass",
        verdict: "pass", review: "none", reviewWhy: "", conditions: false, checked: null, checkedWhy: ""}]}}' |
    jq --arg p "$P" --arg x "$X" --arg h "$H" --arg q "$Q" --arg t "$T" --argjson rw "$RW" "${1:-.}" >"$tmp/f.json"
  # stdout only: on SHIP, stderr says which sign-offs it used.
  out=$("$SCRIPT" decide "$tmp/f.json" 2>/dev/null)
  rc=$?
}
p12=${P:0:12}

d
check 'everything holds: ship' SHIP "$out"
check 'a decision exits 0' 0 "$rc"
d '.mainHead = $p | .compare = {status: "identical", ahead_by: 0, behind_by: 0, commits: []}'
check 'P is main head itself: ship' SHIP "$out"
d '.version = "1.2"'
check 'a bad version refuses' 'REFUSE bad version' "$out"
d '.p = "abc"'
check 'a bad P refuses' 'REFUSE bad P sha' "$out"

# --- unreadable reads refuse ---
d '.unreadable = ["check runs", "main history"]'
check 'any unreadable read refuses, naming it' 'REFUSE unreadable: check runs, main history' "$out"
d 'del(.unreadable)'
check 'facts with no unreadable list refuse' 'REFUSE unreadable: facts' "$out"
d '.mainHead = null'
check 'no main head refuses' 'REFUSE unreadable: main head' "$out"
echo 'not json' >"$tmp/f.json"
out=$("$SCRIPT" decide "$tmp/f.json" 2>&1)
check 'unreadable facts file: exit 2' 2 "$?"
"$SCRIPT" decide "$tmp/missing.json" >/dev/null 2>&1
check 'missing facts file: exit 2' 2 "$?"

# --- 1. on main, first parent, not reverted ---
d '.compare.status = "diverged" | .compare.behind_by = 3'
check 'P not an ancestor of main refuses' "REFUSE P $p12 is not on main (compare says diverged)" "$out"
d '.compare.behind_by = 1'
check 'main behind P refuses' "REFUSE P $p12 is not on main (compare says ahead)" "$out"
d '.compare.ahead_by = 300'
check 'a short history read refuses' 'REFUSE main history read incomplete (2 of 300 commits)' "$out"
d '.compare.commits[0].parents = [$q, $p]'
check 'P only on a side branch (second parent) refuses' "REFUSE P $p12 is not on main first-parent history" "$out"
d ".compare.commits[1].message = \"Revert \\\"fix(x): a thing (#42)\\\" (#45)\\n\\nThis reverts commit $P.\""
check 'a revert naming P refuses' "REFUSE P $p12 (#42) was reverted on main by ${H:0:12}" "$out"
d '.compare.commits[0].message = "revert: the thing\n\nReverts \($p) because it broke main."'
check 'a hand-written revert naming P refuses' "REFUSE P $p12 (#42) was reverted on main by ${X:0:12}" "$out"
d '.compare.commits[0].message = "Revert \"fix(x): a thing (#42)\" (#45)"'
check 'a GitHub revert of P subject refuses' "REFUSE P $p12 (#42) was reverted on main by ${X:0:12}" "$out"
d '.compare.commits[0].message = "Revert #42: test failed on main (auto-revert) (#45)"'
check 'an auto-revert of P PR refuses' "REFUSE P $p12 (#42) was reverted on main by ${X:0:12}" "$out"
d '.compare.commits[0].message = "Revert #420: test failed on main (auto-revert) (#45)"'
check 'a revert of #420 is not a revert of #42' SHIP "$out"
d '.compare.commits[0].message = "fix: follow up on #42 (#45)"'
check 'a later PR naming #42 without reverting it ships' SHIP "$out"
d '.revertPrOpen = true'
check 'an open auto-revert PR for P refuses' "REFUSE an auto-revert PR is open for P $p12" "$out"
d '.revertPrOpen = null'
check 'an unknown auto-revert state refuses' "REFUSE an auto-revert PR is open for P $p12" "$out"

# --- 2. P own full run ---
d '.fullRuns.runs = []'
check 'no full run on P refuses' "REFUSE no completed full browser-test.yml run on P $p12 from push/schedule on main" "$out"
d '.fullRuns.runs[0].event = "merge_group" | .fullRuns.runs[0].head_branch = "gh-readonly-queue/main/pr-42-1"'
check 'the queue run is not the rolling full run' "REFUSE no completed full browser-test.yml run on P $p12 from push/schedule on main" "$out"
d '.fullRuns.runs[0].head_branch = "release/v0.150.0"'
check 'a push run off main does not count' "REFUSE no completed full browser-test.yml run on P $p12 from push/schedule on main" "$out"
d '.fullRuns.runs[0].head_sha = $x'
check 'a run on another commit does not count' "REFUSE no completed full browser-test.yml run on P $p12 from push/schedule on main" "$out"
d '.fullRuns.runs[0].status = "in_progress" | .fullRuns.runs[0].conclusion = null'
check 'a run still going does not count' "REFUSE no completed full browser-test.yml run on P $p12 from push/schedule on main" "$out"
d '.fullRuns.runs[0].conclusion = "failure"'
check 'a red full run refuses' 'REFUSE the newest full browser-test.yml run on P (10) concluded failure' "$out"
d '.fullRuns.runs += [.fullRuns.runs[0] | .id = 11 | .event = "schedule" | .conclusion = "cancelled" | .created_at = "2026-11-23T12:00:00Z"]'
check 'the newest completed run decides, even over an older green one' 'REFUSE the newest full browser-test.yml run on P (11) concluded cancelled' "$out"
d '.fullRuns.runs = [(.fullRuns.runs[0] | .id = 9 | .conclusion = "failure" | .created_at = "2026-11-23T08:00:00Z")] + .fullRuns.runs'
check 'a green run newer than a red one ships' SHIP "$out"
d '.fullRuns.runs += [.fullRuns.runs[0] | .id = 12 | .status = "in_progress" | .conclusion = null | .created_at = "2026-11-23T13:00:00Z"]'
check 'a newer run still going does not hide the completed one' SHIP "$out"
d '.fullRuns.workflows += ["unit-full.yml"]'
check 'every configured full-run workflow must have run' "REFUSE no completed full unit-full.yml run on P $p12 from push/schedule on main" "$out"
d '.fullRuns.workflows = []'
check 'no full-run workflow configured refuses' 'REFUSE no full-run workflow configured' "$out"

# --- 3. required checks from P merge-queue build ---
d '.required += ["lint"]'
check 'a required context with no run refuses' "REFUSE required check lint has no merge-queue run on P $p12" "$out"
d '.checkRuns[0].suite = 8'
check 'a push run on main is not the queue build' "REFUSE required check typecheck has no merge-queue run on P $p12" "$out"
d '.checkRuns[0].app_id = 999'
check 'a check run from another app does not count' "REFUSE required check typecheck has no merge-queue run on P $p12" "$out"
d '.checkRuns[1].conclusion = "failure"'
check 'a red required check refuses' 'REFUSE required check browser-test on P merge-queue build is failure' "$out"
d '.checkRuns[1].status = "in_progress" | .checkRuns[1].conclusion = null'
check 'a pending required check refuses' 'REFUSE required check browser-test on P merge-queue build is in_progress' "$out"
d '.checkRuns[1].conclusion = "neutral"'
check 'neutral is not a pass' 'REFUSE required check browser-test on P merge-queue build is neutral' "$out"
d '.checkRuns[1].conclusion = "skipped"'
check 'skipped passes, as the queue counts it' SHIP "$out"
d '.checkRuns = [(.checkRuns[0] | .id = 90 | .conclusion = "failure")] + .checkRuns'
check 'the latest attempt in a build decides' SHIP "$out"
d '.checkRuns += [(.checkRuns[0] | .id = 200 | .conclusion = "failure")]'
check 'a later red attempt refuses' 'REFUSE required check typecheck on P merge-queue build is failure' "$out"
d '.checkRuns += [(.checkRuns[0] | .id = 300 | .suite = 8 | .conclusion = "failure")]'
check 'a red push run of the same name is not this gate' SHIP "$out"
d '.required = []'
check 'an empty required list refuses' 'REFUSE main required-checks list is empty' "$out"
d '.suites = null'
check 'no suites read refuses' "REFUSE required check typecheck has no merge-queue run on P $p12" "$out"

# --- 3. a workflow an organization ruleset can require counts by workflow id ---
# pr-gates in queue suites 9 and 10; queueRuns says which workflow made each.
pg() { # <suite 9 workflow: repo|ruleset|other> <conclusion> [<suite 10 workflow> <conclusion>]
  local f='.required += ["pr-gates"] | .checkRuns += [{id: 400, name: "pr-gates", status: "completed", conclusion: "'$2'", app_id: 15368, suite: 9}]
    | .queueRuns += [{id: 60, suite: 9, workflow_id: ($rw["pr-gates"]["'$1'"] // 999)}]'
  [ -n "${3:-}" ] && f+=' | .checkRuns += [{id: 401, name: "pr-gates", status: "completed", conclusion: "'$4'", app_id: 15368, suite: 10}]
    | .queueRuns += [{id: 61, suite: 10, workflow_id: ($rw["pr-gates"]["'$3'"] // 999)}]'
  d "$f"
}
pg ruleset success
check "pr-gates: the ruleset's copy counts" SHIP "$out"
pg repo success
check "pr-gates: the repository's copy counts when the ruleset's is absent" SHIP "$out"
pg other success
check 'pr-gates: a run of that name from another workflow does not count' "REFUSE required check pr-gates has no merge-queue run on P $p12" "$out"
pg ruleset failure other success
check 'pr-gates: another workflow cannot stand in for a red one' 'REFUSE required check pr-gates on P merge-queue build is failure' "$out"
pg ruleset success repo success
check 'pr-gates: both copies ran and passed' SHIP "$out"
pg ruleset success repo failure
check "pr-gates: the ruleset's copy passed, the repository's failed" 'REFUSE required check pr-gates: its other copy on P merge-queue build is failure' "$out"
pg ruleset failure repo success
check "pr-gates: the repository's copy passed, the ruleset's failed" 'REFUSE required check pr-gates on P merge-queue build is failure' "$out"
d '.required += ["pr-gates"] | .checkRuns += [{id: 400, name: "pr-gates", status: "completed", conclusion: "success", app_id: 15368, suite: 9}] | .queueRuns = null'
check 'pr-gates: no queue runs read, no workflow known' "REFUSE required check pr-gates has no merge-queue run on P $p12" "$out"
d 'del(.requiredWorkflows)'
check 'no required workflow ids refuses' 'REFUSE unreadable: required workflow ids' "$out"
d '.requiredWorkflows = {}'
check 'an empty id list refuses' 'REFUSE unreadable: required workflow ids' "$out"
# Every id must be a positive integer.
for bad in '"43694804x"' '""' 0 -5 1.5 null; do
  d '.requiredWorkflows["not-held"].ruleset = '"$bad"
  check "an id of $bad refuses" 'REFUSE unreadable: required workflow ids' "$out"
done
d '.requiredWorkflows["not-held"] = "428192937"'
check 'an entry that is not a pair of ids refuses' 'REFUSE unreadable: required workflow ids' "$out"
# The six ids, pinned here as well as in the module: changing one is a two-file edit.
check 'the module names exactly these six workflow ids' \
  '{"not-held":{"repo":428192937,"ruleset":436948046},"pr-gates":{"repo":428209666,"ruleset":436948047},"release-window":{"repo":428197485,"ruleset":436948048}}' \
  "$(jq -cS . <<<"$RW")"

# --- 4. Security read every merge since the previous release (decide) ---
d 'del(.security)'
check 'no Security facts refuse' 'REFUSE unreadable: Security release checks' "$out"
d '.security.merges = null'
check 'no merge list refuses' 'REFUSE unreadable: Security release checks' "$out"
d '.security.merges[0].verdict = "none"'
check 'a merge with no verdict and no signed review refuses, naming the PR' \
  "REFUSE Security has not reviewed #42 at the merged head (no passing security-verdict and no verified signed review); a Security RELEASE-OK for v0.150.0 at P $p12 overrides" "$out"
d '.security.merges[0].verdict = "none" | .security.merges[0].review = "pass"'
check 'a verified signed review stands in for the verdict' SHIP "$out"
d '.security.merges[0].conditions = true | .security.merges[0].checked = "none"'
check 'conditions with no CHECKED refuse' \
  "REFUSE the Security conditions on #42 have no verified CHECKED marker for the merge on main; a Security RELEASE-OK for v0.150.0 at P $p12 overrides" "$out"
d '.security.merges[0].conditions = null'
check 'an unknown conditions state counts as conditions' \
  "REFUSE the Security conditions on #42 have no verified CHECKED marker for the merge on main; a Security RELEASE-OK for v0.150.0 at P $p12 overrides" "$out"
d '.security.merges[0].conditions = true | .security.merges[0].checked = "pass"'
check 'conditions with a verified CHECKED ship' SHIP "$out"
d '.security.merges[0] |= (.verdict = "none" | .backmerge = true)'
check 'the back-merge is exempt' SHIP "$out"
d '.security.merges = [range(12) | {sha: $p, pr: (100 + .), gates: "pass", verdict: "none", review: "none", conditions: false}]'
check 'a long list names ten PRs and counts the rest' \
  "REFUSE Security has not reviewed #100, #101, #102, #103, #104, #105, #106, #107, #108, #109, and 2 more at the merged head (no passing security-verdict and no verified signed review); a Security RELEASE-OK for v0.150.0 at P $p12 overrides" "$out"
d '.security.merges[0].pr = 0'
check 'a main commit with no merged PR refuses' \
  "REFUSE main commit $p12 since v0.149.0 has no merged pull request, so the Security review of it cannot be checked" "$out"
d '.security.merges = null | .security.tooMany = 200'
check 'a range too long to read refuses' \
  "REFUSE the range since v0.149.0 holds 200 merges, more than the gate reads; a Security RELEASE-OK for v0.150.0 at P $p12 covers it" "$out"
d '.security = {releaseOk: {issue: 7, comment: "comment 70", version: "0.150.0", p: $p}, qaGo: .security.qaGo, merges: null}'
check 'a RELEASE-OK in the facts ships' SHIP "$("$SCRIPT" decide "$tmp/f.json" 2>/dev/null)"
check '... and says so on stderr' 'release-gate: Security'"'"'s RELEASE-OK (issue #7, comment 70) stood in for the per-merge Security checks since the previous release (never for cherry-picks after P)' \
  "$("$SCRIPT" decide "$tmp/f.json" 2>&1 >/dev/null | grep -F "RELEASE-OK")"
d '.security = {releaseOk: {issue: 7, comment: "comment 70", version: "0.150.0", p: $p}, qaGo: .security.qaGo, merges: null, tip: $h, picks: [{pick: $x, source: $q, pr: 9, gates: "pass", verdict: "none", review: "none", conditions: false}]}'
check 'a RELEASE-OK in the facts does not cover a failing pick' \
  "REFUSE Security has not reviewed #9 (picked as ${X:0:12}) at the merged head (no passing security-verdict and no verified signed review); a RELEASE-OK never covers cherry-picks after P" "$out"
d '.security = {releaseOk: {issue: 7, comment: "comment 70", version: "0.150.0", p: $p}, qaGo: .security.qaGo, merges: null, tip: $h, picks: null}'
check '... and picks it could not read refuse' 'REFUSE unreadable: Security release checks' "$out"
d '.security = {releaseOk: {issue: 7, comment: "comment 70", version: "0.150.0", p: $p}, qaGo: .security.qaGo, merges: null} | .fullRuns.runs = []'
check 'RELEASE-OK covers rule 4 only' "REFUSE no completed full browser-test.yml run on P $p12 from push/schedule on main" "$out"
check '... and is not claimed when the gate refuses' '' "$("$SCRIPT" decide "$tmp/f.json" 2>&1 >/dev/null)"
d '.security.releaseOk = {issue: 7, comment: "comment 70", version: "0.150.0", p: $x} | .security.merges[0].verdict = "none"'
check 'a RELEASE-OK naming another P does not stand in' \
  "REFUSE Security has not reviewed #42 at the merged head (no passing security-verdict and no verified signed review); a Security RELEASE-OK for v0.150.0 at P $p12 overrides" "$out"
d '.security.releaseOk = {issue: 7, comment: "comment 70", version: "0.151.0", p: $p} | .security.merges[0].verdict = "none"'
check 'a RELEASE-OK naming another version does not stand in' \
  "REFUSE Security has not reviewed #42 at the merged head (no passing security-verdict and no verified signed review); a Security RELEASE-OK for v0.150.0 at P $p12 overrides" "$out"

# --- 4. an exact auto-revert needs no sign-off of its own (decide) ---
# #42 (P) reverts W (#41), a merge in the range; rv <revert> [<more jq>].
rv() {
  d '.security.merges += [{sha: "ffffffffffffffffffffffffffffffffffffffff", pr: 41, head: "3434343434343434343434343434343434343434",
      backmerge: false, gates: "pass", verdict: "pass", review: "none", reviewWhy: "", conditions: false, checked: null,
      checkedWhy: "", revert: null}]
    | .security.merges[0] |= (.verdict = "none" | .revert = '"$1"') | '"${2:-.}"
}
W12=${W:0:12}
exact="{exact: true, of: \"$W\", ofPr: 41, ancestor: true, beforeBase: false}"
rv "$exact"
check 'an exact revert of a reviewed merge in the range ships with no sign-off' SHIP "$out"
check '... and says so on stderr' "release-gate: #42 is an exact revert of $W (#41), proven by main's scripts/ci/exact-revert-check.sh, so it needed no Security sign-off of its own (DOR-5122)" \
  "$("$SCRIPT" decide "$tmp/f.json" 2>&1 >/dev/null | grep -F 'exact revert')"
rv '{exact: false, why: "its tree differs"}'
check 'not an exact revert: refused as unreviewed' \
  "REFUSE Security has not reviewed #42 at the merged head (no passing security-verdict and no verified signed review); a Security RELEASE-OK for v0.150.0 at P $p12 overrides" "$out"
rv "$exact" '.security.merges[1].verdict = "none"'
check 'a revert of a merge Security did not review is no free pass' \
  "REFUSE Security has not reviewed #42, #41 at the merged head (no passing security-verdict and no verified signed review); #42 is an exact revert of $W12 (#41), which is neither a merge Security reviewed in this range nor in the previous release; a Security RELEASE-OK for v0.150.0 at P $p12 overrides" "$out"
rv "$exact" '.security.merges[1] |= (.verdict = "none" | .revert = {exact: true, of: $q, ofPr: 9, ancestor: true, beforeBase: true})'
check 'a revert of a revert (no review of its own) is no free pass' \
  "REFUSE Security has not reviewed #42 at the merged head (no passing security-verdict and no verified signed review); #42 is an exact revert of $W12 (#41), which is neither a merge Security reviewed in this range nor in the previous release; a Security RELEASE-OK for v0.150.0 at P $p12 overrides" "$out"
rv "{exact: true, of: \"$W\", ofPr: 40, ancestor: true, beforeBase: false}"
check 'S in the range under another PR number does not count' \
  "REFUSE Security has not reviewed #42 at the merged head (no passing security-verdict and no verified signed review); #42 is an exact revert of $W12 (#40), which is neither a merge Security reviewed in this range nor in the previous release; a Security RELEASE-OK for v0.150.0 at P $p12 overrides" "$out"
rv "{exact: true, of: \"$W\", ofPr: 41, ancestor: false, beforeBase: false}"
check 'S not in P history refuses' \
  "REFUSE Security has not reviewed #42 at the merged head (no passing security-verdict and no verified signed review); #42 is an exact revert of $W12 (#41), which is not in P history; a Security RELEASE-OK for v0.150.0 at P $p12 overrides" "$out"
rv '{exact: true, of: $q, ofPr: 30, ancestor: true, beforeBase: true}'
check 'a revert of a commit in the previous release ships' SHIP "$out"
rv '{exact: true, of: $q, ofPr: 30, ancestor: false, beforeBase: true}'
check '... only when it is in P history too' \
  "REFUSE Security has not reviewed #42 at the merged head (no passing security-verdict and no verified signed review); #42 is an exact revert of ${Q:0:12} (#30), which is not in P history; a Security RELEASE-OK for v0.150.0 at P $p12 overrides" "$out"
rv '{exact: true, of: "abc", ofPr: 30, ancestor: true, beforeBase: true}'
check 'a malformed reverted sha refuses' \
  "REFUSE Security has not reviewed #42 at the merged head (no passing security-verdict and no verified signed review); #42 is an exact revert of abc (#30), which is neither a merge Security reviewed in this range nor in the previous release; a Security RELEASE-OK for v0.150.0 at P $p12 overrides" "$out"
rv "$exact" '.security.merges[0].gates = "none"'
check 'an exact revert still needs pr-gates at its head' \
  "REFUSE no passing pr-gates at the merged head of #42, so it may have merged outside the merge queue; a Security RELEASE-OK for v0.150.0 at P $p12 overrides" "$out"
rv "$exact" '.security.merges[0] |= (.conditions = true | .checked = "none")'
check '... and a CHECKED marker when conditions were posted' \
  "REFUSE the Security conditions on #42 have no verified CHECKED marker for the merge on main; a Security RELEASE-OK for v0.150.0 at P $p12 overrides" "$out"

# --- 5. QA's GO for exactly this version and P (decide) ---
nogo="REFUSE no QA GO for v0.150.0 at P $P; QA must post it for this exact version and full P on a release-ok issue, with its provenance line"
d
check 'both sign-offs exact: ship' SHIP "$out"
check '... and decide names the GO' "release-gate: QA's GO (issue #3, comment 301) names this version and P" \
  "$("$SCRIPT" decide "$tmp/f.json" 2>&1 >/dev/null)"
d '.security.qaGo = null'
check 'no QA GO refuses, naming the P it wanted' "$nogo" "$out"
d '.security.qaGo.p = $x'
check 'a GO for another P refuses' "$nogo" "$out"
d '.security.qaGo.p = ($p | .[0:12])'
check 'a GO for a short P refuses' "$nogo" "$out"
d '.security.qaGo.version = "0.151.0"'
check 'a GO for another version refuses' "$nogo" "$out"
d '.security.qaGo = "comment 301"'
check 'a GO that is not a record refuses' "$nogo" "$out"
d '.security = {releaseOk: {issue: 7, comment: "comment 70", version: "0.150.0", p: $p}, qaGo: null, merges: null}'
check 'a RELEASE-OK never stands in for the GO' "$nogo" "$out"
d '.security.merges[0].verdict = "none" | .security.qaGo = null'
check 'a one-merge range with neither sign-off refuses on Security first' \
  "REFUSE Security has not reviewed #42 at the merged head (no passing security-verdict and no verified signed review); a Security RELEASE-OK for v0.150.0 at P $p12 overrides" "$out"
d '.security.qaGo = null | .fullRuns.runs = []'
check 'the GO is checked last' "REFUSE no completed full browser-test.yml run on P $p12 from push/schedule on main" "$out"
d '.security.qaGo = {issue: 3, comment: "comment 301", version: "0.148.0", p: $p, shipped: $p}'
check 'a rollback: the GO of an older version that shipped from this P ships' SHIP "$out"
check '... and decide says so' "release-gate: QA's GO for v0.148.0 (issue #3, comment 301) stands for this rollback: v0.148.0 shipped from this same P" \
  "$("$SCRIPT" decide "$tmp/f.json" 2>&1 >/dev/null | grep -F "QA's GO")"
d '.security.qaGo = {issue: 3, comment: "comment 301", version: "0.148.0", p: $p, shipped: $x}'
check 'a rollback to a new P: an older GO for this P, shipped elsewhere, refuses' "$nogo" "$out"
d '.security.qaGo = {issue: 3, comment: "comment 301", version: "0.148.0", p: $p}'
check 'an older GO for this P with nothing shipped refuses' "$nogo" "$out"
d '.security.qaGo = {issue: 3, comment: "comment 301", version: "0.151.0", p: $p, shipped: $p}'
check 'a GO for a newer version never stands in' "$nogo" "$out"
d '.security.qaGo = {issue: 3, comment: "comment 301", version: "0.148.0", p: $x, shipped: $x}'
check 'a reused GO must still name this P' "$nogo" "$out"

# --- 5. or a green release-qa run for exactly this version, P and tip (DOR-5740) ---
qarun='{id: 900, path: ".github/workflows/release-qa.yml", head_branch: "main", event: "workflow_dispatch",
  status: "completed", conclusion: "success", display_title: ("release-qa v0.150.0 " + $p + " " + $t),
  created_at: "2026-11-23T11:00:00Z", repository: "made-up/repo"}'
# qr [<run edit>] [<facts edit>]: no GO comment, one release-qa run, the gate
# asked about release-branch tip T.
qr() { d ".repo = \"made-up/repo\" | .security.qaGo = null | .security.tip = \$t | .security.picks = [] | .security.qaRuns = [$qarun | ${1:-.}] | ${2:-.}"; }
qr
check 'no GO comment, a green release-qa run for this version, P and tip: ship' SHIP "$out"
check '... and decide names the run' "release-gate: release-qa run 900 (release-qa v0.150.0 $P $T) stands as QA's GO" \
  "$("$SCRIPT" decide "$tmp/f.json" 2>&1 >/dev/null)"
# The GO binds to the tip it tested: a pick since then moved the branch.
qr '.display_title = "release-qa v0.150.0 " + $p + " " + $h'
check 'a green run for an older tip, right P, is no GO' "$nogo" "$out"
qr . '.security.tip = $h'
check 'a green run when the gate is asked about a newer tip is no GO' "$nogo" "$out"
qr '.display_title = "release-qa v0.150.0 " + $p'
check 'a run naming P alone (the old title) is no GO' "$nogo" "$out"
qr '.display_title = "release-qa v0.150.0 " + $p + " " + ($t | .[0:12])'
check 'a run naming a short tip is no GO' "$nogo" "$out"
qr . '.security.tip = null | .security.picks = null'
check 'with no tip (the cut) no run is the GO' "$nogo" "$out"
qr '.display_title = "release-qa v0.150.0 " + $p + " "' '.security.tip = ""'
check 'an empty tip never matches a run' "$nogo" "$out"
qr '.path = ".github/workflows/other.yml"'
check 'the same run name from another workflow file is no GO' "$nogo" "$out"
qr '.path = ".github/workflows/release-qa.yml.bak"'
check 'a path that only starts the same is no GO' "$nogo" "$out"
qr '.event = "pull_request"'
check 'a pull_request run is no GO' "$nogo" "$out"
qr '.event = "push"'
check 'a push run is no GO' "$nogo" "$out"
qr '.head_branch = "feature/x"'
check 'a run off main is no GO' "$nogo" "$out"
qr '.repository = "stranger/repo"'
check 'a run from another repository is no GO' "$nogo" "$out"
qr '.display_title = "release-qa v0.151.0 " + $p + " " + $t'
check 'a run for another version is no GO' "$nogo" "$out"
qr '.display_title = "release-qa v0.150.0 " + $x + " " + $t'
check 'a run for another P is no GO' "$nogo" "$out"
qr '.display_title = "release-qa v0.150.0 " + ($p | .[0:12]) + " " + $t'
check 'a run naming a short P is no GO' "$nogo" "$out"
qr '.display_title = "release-qa v0a150a0 " + $p + " " + $t'
check 'the name is compared as a string, never as a pattern' "$nogo" "$out"
qr '.display_title = "release-qa v0.150.0 " + $p + " " + $t + " (rehearsal)"'
check 'a longer run name is no GO' "$nogo" "$out"
qr '.conclusion = "failure"'
check 'a failed run is no GO' "$nogo" "$out"
qr '.conclusion = "cancelled"'
check 'a cancelled run is no GO' "$nogo" "$out"
qr '.status = "in_progress" | .conclusion = null'
check 'a run still going is no GO' "$nogo" "$out"
qr '.status = "in_progress"'
check 'a run not completed is no GO, whatever its conclusion says' "$nogo" "$out"
qr . 'del(.repo)'
check 'facts that name no repository take no run' "$nogo" "$out"
qr . '.security.qaRuns = {"0": .security.qaRuns[0]}'
check 'runs that are not a list take no run' "$nogo" "$out"
qr '.conclusion = "failure"' '.security.qaRuns += [.security.qaRuns[0] | .id = 899 | .conclusion = "success"]'
check 'any green run for this version, P and tip is the GO' SHIP "$out"
qr '.conclusion = "failure"' '.security.qaGo = {issue: 3, comment: "comment 301", version: "0.150.0", p: $p}'
check 'a GO comment still ships beside a failed run' SHIP "$out"
qr . '.fullRuns.runs = []'
check 'a green run still comes last' "REFUSE no completed full browser-test.yml run on P $p12 from push/schedule on main" "$out"

# --- 4. pr-gates read at each merged head (decide) ---
ungated="REFUSE no passing pr-gates at the merged head of #42, so it may have merged outside the merge queue; a Security RELEASE-OK for v0.150.0 at P $p12 overrides"
d '.security.merges[0].gates = "none"'
check 'a merge with no pr-gates at its head refuses, naming the PR' "$ungated" "$out"
d '.security.merges[0].gates = "failure"'
check 'a failed pr-gates refuses' "$ungated" "$out"
d '.security.merges[0] |= del(.gates)'
check 'an unknown pr-gates state refuses' "$ungated" "$out"
d '.security.merges[0].gates = "none" | .security.releaseOk = {issue: 7, comment: "comment 70", version: "0.150.0", p: $p}'
check 'a RELEASE-OK covers it (b1)' SHIP "$out"
d '.security.merges[0] |= (.gates = "none" | .backmerge = true)'
check 'the back-merge needs none' SHIP "$out"

# --- facts, through a stubbed gh ---
cat >"$tmp/gh" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$GH_LOG"
# Print a --jq result the way gh does: a string raw, a null as an empty line
# (`jq -r` alone prints "null"), anything else as compact JSON.
gh_jq() {
  jq -rc "($1
) | if . == null then \"\" else . end" "${@:2}"
}
filter=.
args=("$@")
for ((i = 0; i < ${#args[@]}; i++)); do [ "${args[$i]}" = --jq ] && filter=${args[$((i + 1))]}; done
path="$*"
sha_after() { local r=${path#*/"$1"/}; echo "${r%%[/?]*}"; }
case "$*" in
  # An exact revert's S against P or the previous release: anc-<S>-<target>.
  *"/compare/"*"?per_page=1 "*) r=${path#*/compare/} && r=${r%%\?*} && f=anc-${r%%...*}-${r##*...} ;;
  *"/contents/scripts/ci/exact-revert-check.sh"*) f=exact-revert ;;
  *"/commits/main"*) f=main ;;
  *"/compare/$R..."*) f=compare-sec ;;
  *"/compare/$P...$T"*) f=compare-rel ;;
  *"/compare/main..."*) f=compare-mainbase ;;
  *"/compare/"*"...$P?"*) f=compare-drift ;;
  *"/compare/"*) f=compare ;;
  *"/contents/ci/security/allowed_signers"*) f=signers ;;
  *"/contents/ci/pm-go-paths.json"*) f=pm-list ;;
  *"/contents/scripts/ci/pm-go-paths.jq"*) f=pm-module ;;
  *"/git/matching-refs/tags/v"*) f=tags ;;
  *"/git/ref/tags/"*) f=tagref ;;
  *"/git/tags/"*) f=tagobj ;;
  *"/issues?labels=release-ok"*) f=release-ok-issues ;;
  *"/issues/"*"/comments"*) f=comments-$(sha_after issues) ;;
  *"/commits/"*"/statuses"*) f=statuses-$(sha_after commits) ;;
  *"/commits/"*"/check-runs?check_name=pr-gates"*) f=prgates-$(sha_after commits) ;;
  *"/commits/"*"/pulls"*) f=pulls-$(sha_after commits) && [ -f "$FX/$f" ] || f=pulls ;;
  *"/contents/ci/required-checks.json"*) f=contents ;;
  *"/contents/.github/scripts/required-workflow-runs.jq"*) f=module ;;
  *"/actions/runs?"*) f=qruns ;;
  *"/check-runs"*) f=checkruns ;;
  *"/check-suites"*) f=suites ;;
  # Rule 6: a squash's files (files-<sha>), none when no fixture names it.
  *"/commits/"[0-9a-f]*"?per_page=100 "*) f=files-$(sha_after commits) && [ -f "$FX/$f" ] || f=files-none ;;
  *"/commits/"*) f=commit ;;
  *"/pulls?"*) f=open ;;
  *"/actions/workflows/"*) all="$*" && w=${all#*/actions/workflows/} && f=runs-${w%%/*} ;;
  *) exit 1 ;;
esac
[ -f "$FX/$f" ] || exit 1
gh_jq "$filter" "$FX/$f"
EOF
chmod +x "$tmp/gh"
fx=$tmp/fx
mkdir -p "$fx"
export GH="$tmp/gh" GH_LOG="$tmp/gh.log" REPO=made-up/repo FX=$fx R P T
echo "{\"sha\":\"$H\"}" >"$fx/main"
# Two pages, as `gh api --paginate` hands them to --jq.
jq -nc --arg p "$P" --arg x "$X" '{status: "ahead", ahead_by: 2, behind_by: 0,
  commits: [{sha: $x, parents: [{sha: $p}], commit: {message: "fix(y): another (#43)"}}]}' >"$fx/compare"
jq -nc --arg x "$X" --arg h "$H" '{status: "ahead", ahead_by: 2, behind_by: 0,
  commits: [{sha: $h, parents: [{sha: $x}], commit: {message: "feat(z): more (#44)"}}]}' >>"$fx/compare"
jq -nc --arg c "$(printf '{"ruleset":1,"contexts":["typecheck","browser-test"]}\n' | base64 | tr -d '\n')" \
  '{content: ($c | .[0:20] + "\n" + .[20:])}' >"$fx/contents"
printf '%s\n' '{"commit":{"message":"fix(x): a thing (#42)\n\nbody"}}' >"$fx/commit"
# merged <n> <squash> <head> [<author> <type> <ref>]: commits/<squash>/pulls.
merged() {
  jq -nc --argjson n "$1" --arg m "$2" --arg h "$3" --arg a "${4:-someone}" --arg t "${5:-User}" --arg r "${6:-fix/x}" \
    '[{number: ($n - 1), merged_at: null},
      {number: $n, merged_at: "2026-11-23T09:00:00Z", merge_commit_sha: $m, base: {ref: "main"},
       head: {sha: $h, ref: $r, repo: {full_name: "made-up/repo"}}, user: {login: $a, type: $t}}]'
}
merged 42 "$P" "$HP" >"$fx/pulls"
merged 41 "$W" "$HW" >"$fx/pulls-$W"
echo '[]' >"$fx/open"
jq -nc --arg p "$P" '{total_count: 2, workflow_runs: [
  {id: 10, event: "push", status: "completed", conclusion: "success", head_sha: $p, head_branch: "main",
   created_at: "2026-11-23T10:00:00Z", path: ".github/workflows/browser-test.yml"},
  {id: 5, event: "merge_group", status: "completed", conclusion: "success", head_sha: $p,
   head_branch: "gh-readonly-queue/main/pr-42-1", created_at: "2026-11-23T09:00:00Z", path: ".github/workflows/browser-test.yml"}]}' \
  >"$fx/runs-browser-test.yml"
# The full unit sweep is a rolling run on main too (#4257): the same shape.
sed 's|browser-test\.yml|test.yml|g' "$fx/runs-browser-test.yml" >"$fx/runs-test.yml"
jq -nc '{total_count: 3, check_runs: [
  {id: 100, name: "typecheck", status: "completed", conclusion: "success", app: {id: 15368}, check_suite: {id: 7}},
  {id: 101, name: "browser-test", status: "completed", conclusion: "success", app: {id: 15368}, check_suite: {id: 7}}]}' >"$fx/checkruns"
jq -nc '{total_count: 3, check_runs: [
  {id: 102, name: "db-check", status: "completed", conclusion: "success", app: {id: 15368}, check_suite: {id: 8}}]}' >>"$fx/checkruns"
jq -nc '{total_count: 2, check_suites: [{id: 7, head_branch: "gh-readonly-queue/main/pr-42-1", app: {id: 15368}},
  {id: 8, head_branch: "main", app: {id: 15368}}]}' >"$fx/suites"
jq -nc --arg c "$(base64 <"$repo_root/.github/scripts/required-workflow-runs.jq" | tr -d '\n')" \
  '{content: ($c | .[0:60] + "\n" + .[60:])}' >"$fx/module"
jq -nc '{total_count: 1, workflow_runs: [{id: 5, check_suite_id: 7, workflow_id: 321}]}' >"$fx/qruns"
# No release-qa run yet (rule 5's other way to a GO, DOR-5740).
echo '{"total_count":0,"workflow_runs":[]}' >"$fx/runs-release-qa.yml"
# Rule 6 (DOR-5741): main's PM path list and matching rule, read at the head
# facts compared; a squash with no files fixture touches nothing.
jq -nc --arg c "$(base64 <"$repo_root/ci/pm-go-paths.json" | tr -d '\n')" '{content: ($c | .[0:60] + "\n" + .[60:])}' >"$fx/pm-list"
jq -nc --arg c "$(base64 <"$repo_root/scripts/ci/pm-go-paths.jq" | tr -d '\n')" '{content: ($c | .[0:60] + "\n" + .[60:])}' >"$fx/pm-module"
echo '{"files":[]}' >"$fx/files-none"

# Rule 4's reads. Throwaway keys: `key` is Security's (in the test signers,
# under the three namespaces main's file has), `other` is not.
keys=$tmp/keys
mkdir -p "$keys"
ssh-keygen -q -t ed25519 -N '' -C test-security -f "$keys/key" || exit 1
ssh-keygen -q -t ed25519 -N '' -C test-other -f "$keys/other" || exit 1
for ns in dorkos-security-review dorkos-security-checked dorkos-security-release-ok; do
  printf 'security@dorkos namespaces="%s" %s\n' "$ns" "$(cut -d' ' -f1,2 "$keys/key.pub")"
done >"$keys/allowed_signers"
jq -nc --arg c "$(base64 <"$keys/allowed_signers" | tr -d '\n')" '{content: ($c | .[0:60] + "\n" + .[60:])}' >"$fx/signers"
jq -nc --arg s "$S" '[{ref: "refs/tags/v0.148.0", object: {type: "commit", sha: $s}}, {ref: "refs/tags/v0.149.0"}, {ref: "refs/tags/v0.150.0"},
  {ref: "refs/tags/v0.99.0"}, {ref: "refs/tags/v0.149.0-rc.1"}]' >"$fx/tags"
jq -nc --arg r "$R" '{object: {type: "commit", sha: $r}}' >"$fx/tagref"
# R...P: W then P on main, past V where release v0.149.0 meets it.
jq -nc --arg p "$P" --arg w "$W" --arg v "$V" '{status: "diverged", ahead_by: 2, behind_by: 1,
  commits: [{sha: $w, parents: [{sha: $v}], commit: {message: "fix(w): w (#41)"}},
            {sha: $p, parents: [{sha: $w}], commit: {message: "fix(x): a thing (#42)\n\nbody"}}]}' >"$fx/compare-sec"
echo '[]' >"$fx/release-ok-issues"
# Where a GO for this version at another commit stands against P (DOR-5689).
jq -nc '{status: "behind", ahead_by: 0, behind_by: 1, commits: []}' >"$fx/compare-drift"
# st <context> <state> [<login> [<time>]]: one commit status.
st() {
  jq -nc --arg c "$1" --arg s "$2" --arg l "${3:-github-actions[bot]}" --arg t "${4:-2026-11-23T08:00:00Z}" \
    '{id: 1, context: $c, state: $s, creator: {login: $l}, created_at: $t}'
}
go_text() { echo "dorkos-qa-go v1 repo=made-up/repo version=$1 p=$2"; }
# gates <conclusion>...: pr-gates check runs on a merged head, one suite each.
gates() {
  local i=0 c
  for c in "$@"; do
    i=$((i + 1))
    jq -nc --argjson i "$i" --arg c "$c" '{id: $i, status: "completed", conclusion: $c, check_suite: {id: $i}}'
  done | jq -s '{total_count: length, check_runs: .}'
}
# qa_go <association> <body>: release-ok issue 3's one comment.
# prov <agent> [<name>]: an agent provenance line, as @dorkos/shared/provenance writes it.
prov() {
  printf '<!-- %s {"v":2,"harness":"claude-code","agent":"%s","chat":"dork:chat:1a2b3c4d"} -->' "${2:-agent:provenance}" "$1"
}
QA=dork:agent:01M57RQ2F88MFMBCEQF1CF70DH
# qa_go <association> <body> [<last line>]: release-ok issue 3's one comment,
# ending with QA's provenance line unless another last line is given.
qa_go() {
  local b
  b=$(printf '%s\n%s' "$2" "${3-$(prov "$QA")}")
  jq -n --arg a "$1" --arg b "$b" '[{id: 301, created_at: "2026-11-23T09:30:00Z", author_association: $a, body: $b}]' >"$fx/comments-3"
}
# Every merge passed the cloud verdict, none carried conditions, no comments,
# and QA's GO for v0.150.0 at P sits on release-ok issue 3.
sec_reset() {
  local f
  for f in "$fx"/statuses-* "$fx"/comments-* "$fx"/release-ok-*; do rm -f "$f"; done
  echo '[{"number":3}]' >"$fx/release-ok-issues"
  qa_go MEMBER "$(go_text 0.150.0 "$P")"
  st security-verdict success | jq -s . >"$fx/statuses-$HP"
  st security-verdict success | jq -s . >"$fx/statuses-$HW"
  gates success >"$fx/prgates-$HP"
  gates success >"$fx/prgates-$HW"
  echo '[]' >"$fx/statuses-$P"
  echo '[]' >"$fx/statuses-$W"
  echo '[]' >"$fx/comments-42"
  echo '[]' >"$fx/comments-41"
  merged 41 "$W" "$HW" >"$fx/pulls-$W"
}
sec_reset

: >"$GH_LOG"
"$SCRIPT" facts 0.150.0 "$P" >"$tmp/facts.json" 2>"$tmp/err"
check 'facts exits 0' 0 "$?"
out=$("$SCRIPT" decide "$tmp/facts.json" 2>/dev/null)
check 'facts feed decide end to end' SHIP "$out"
check 'nothing unreadable' '[]' "$(jq -c .unreadable "$tmp/facts.json")"
check 'the merged PR is P PR' 42 "$(jq -r .pr "$tmp/facts.json")"
check 'the subject is the first line only' 'fix(x): a thing (#42)' "$(jq -r .pSubject "$tmp/facts.json")"
check 'both history pages are read' "$X $H" "$(jq -r '[.compare.commits[].sha] | join(" ")' "$tmp/facts.json")"
check 'required contexts come from main copy' 'typecheck,browser-test' "$(jq -r '.required | join(",")' "$tmp/facts.json")"
check 'it reads main required checks at the head it compared' yes "$(grep -qF "contents/ci/required-checks.json?ref=$H" "$GH_LOG" && echo yes || echo no)"
check 'it compares P to that same head' yes "$(grep -qF "compare/$P...$H" "$GH_LOG" && echo yes || echo no)"
check "main's required workflow ids, resolved from its module" "$RW" "$(jq -c .requiredWorkflows "$tmp/facts.json")"
check 'it reads that module at the head it compared' yes "$(grep -qF "contents/.github/scripts/required-workflow-runs.jq?ref=$H" "$GH_LOG" && echo yes || echo no)"
check "which workflow made each of P's merge-queue suites" '[{"id":5,"suite":7,"workflow_id":321}]' "$(jq -c .queueRuns "$tmp/facts.json")"
check 'it reads only GitHub Actions check runs' yes "$(grep -qF "check-runs?app_id=15368" "$GH_LOG" && echo yes || echo no)"
check 'it reads every attempt of each check run' yes "$(grep -qF "check-runs?app_id=15368&filter=all&" "$GH_LOG" && echo yes || echo no)"
check 'it looks for P own auto-revert branch' yes "$(grep -qF "head=made-up:auto-revert/${P:0:12}" "$GH_LOG" && echo yes || echo no)"
check 'every read names github.com, never a GH_HOST from the shell' 0 "$(grep -cv -- '--hostname github.com ' "$GH_LOG" | tr -d ' ')"
check 'facts makes no write call' no "$(grep -qE -- '--method|-X |-f |--field|--input' "$GH_LOG" && echo yes || echo no)"

# A red full unit run on P refuses, like a red browser run (the default list has both).
sed 's|"conclusion":"success","head_sha"|"conclusion":"failure","head_sha"|' "$fx/runs-test.yml" >"$fx/runs-test.yml.red"
cp "$fx/runs-test.yml" "$fx/runs-test.yml.green"
cp "$fx/runs-test.yml.red" "$fx/runs-test.yml"
"$SCRIPT" facts 0.150.0 "$P" >"$tmp/facts.json" 2>/dev/null
check 'a red full unit run on P refuses' 'REFUSE the newest full test.yml run on P (10) concluded failure' "$("$SCRIPT" decide "$tmp/facts.json")"
cp "$fx/runs-test.yml.green" "$fx/runs-test.yml"

FULL_RUN_WORKFLOWS='browser-test.yml unit-full.yml' "$SCRIPT" facts 0.150.0 "$P" >"$tmp/facts.json" 2>/dev/null
check 'an unreadable extra full-run workflow is named' '["unit-full.yml runs"]' "$(jq -c .unreadable "$tmp/facts.json")"
check '... and refuses' 'REFUSE unreadable: unit-full.yml runs' "$("$SCRIPT" decide "$tmp/facts.json")"

mv "$fx/checkruns" "$fx/checkruns.ok"
jq -c '.total_count = 9' "$fx/checkruns.ok" >"$fx/checkruns"
: >"$GH_LOG"
"$SCRIPT" facts 0.150.0 "$P" >"$tmp/facts.json" 2>/dev/null
check 'a check-run list that does not add up is unreadable' 'REFUSE unreadable: check runs' "$("$SCRIPT" decide "$tmp/facts.json")"
check 'it is read three times before giving up' 3 "$(grep -c 'check-runs?app_id' "$GH_LOG" | tr -d ' ')"
mv "$fx/checkruns.ok" "$fx/checkruns"

echo '{"content":"bm90IGpzb24K"}' >"$fx/contents.bad"
mv "$fx/contents" "$fx/contents.ok" && mv "$fx/contents.bad" "$fx/contents"
"$SCRIPT" facts 0.150.0 "$P" >"$tmp/facts.json" 2>/dev/null
check 'an unparseable required-checks file refuses' 'REFUSE unreadable: required checks' "$("$SCRIPT" decide "$tmp/facts.json")"
mv "$fx/contents.ok" "$fx/contents"

mv "$fx/module" "$fx/module.ok"
echo '{"content":"bm90IGpxCg=="}' >"$fx/module"
"$SCRIPT" facts 0.150.0 "$P" >"$tmp/facts.json" 2>/dev/null
check 'a module that does not load refuses' 'REFUSE unreadable: required workflow ids' "$("$SCRIPT" decide "$tmp/facts.json")"
jq -nc --arg c "$(sed '/"not-held":/s/ruleset: [0-9]*/ruleset: ""/' "$repo_root/.github/scripts/required-workflow-runs.jq" | base64 | tr -d '\n')" '{content: $c}' >"$fx/module"
"$SCRIPT" facts 0.150.0 "$P" >"$tmp/facts.json" 2>/dev/null
check "a module with an empty-string id refuses, through facts" 'REFUSE unreadable: required workflow ids' "$("$SCRIPT" decide "$tmp/facts.json")"
rm "$fx/module"
"$SCRIPT" facts 0.150.0 "$P" >"$tmp/facts.json" 2>/dev/null
check 'an unreadable module refuses' 'REFUSE unreadable: required workflow ids' "$("$SCRIPT" decide "$tmp/facts.json")"
mv "$fx/module.ok" "$fx/module"
mv "$fx/qruns" "$fx/qruns.ok"
"$SCRIPT" facts 0.150.0 "$P" >"$tmp/facts.json" 2>/dev/null
check 'unreadable queue runs refuse' 'REFUSE unreadable: queue runs' "$("$SCRIPT" decide "$tmp/facts.json")"
mv "$fx/qruns.ok" "$fx/qruns"

mv "$fx/main" "$fx/main.ok"
"$SCRIPT" facts 0.150.0 "$P" >"$tmp/facts.json" 2>/dev/null
check 'an unreadable main still writes facts' 0 "$?"
check '... that refuse on it' 'REFUSE unreadable: main head' "$("$SCRIPT" decide "$tmp/facts.json")"
mv "$fx/main.ok" "$fx/main"

mv "$fx/pulls" "$fx/pulls.ok"
"$SCRIPT" facts 0.150.0 "$P" >"$tmp/facts.json" 2>/dev/null
check 'an unreadable PR lookup refuses' 'REFUSE unreadable: P pull request, Security: the pull request for bbbbbbbbbbbb' "$("$SCRIPT" decide "$tmp/facts.json")"
mv "$fx/pulls.ok" "$fx/pulls"

# --- 4. Security's signed markers, through facts (real signatures) ---
# sign <key> <namespace> <text>: an armored SSH signature over <text>, no newline.
sign() { printf '%s' "$3" | ssh-keygen -q -Y sign -f "$1" -n "$2"; }
# marker <namespace> <text> [<key> [<signed text>]]: a marker comment body.
marker() { printf '<!-- %s\n%s\n-->' "$2" "$(sign "${3:-$keys/key}" "$1" "${4:-$2}")"; }
review_text() { echo "dorkos-security-review v1 repo=made-up/repo pr=$1 head=$2 verdict=pass"; }
checked_text() { echo "dorkos-security-checked v1 repo=made-up/repo pr=$1 sha=$2"; }
ok_text() { echo "dorkos-security-release-ok v1 repo=made-up/repo version=$1 p=$2"; }
# comments_on <issue> <body>...: that issue's or PR's comments, oldest first.
comments_on() {
  local n=$1 i=0 b
  shift
  for b in "$@"; do
    i=$((i + 1))
    jq -n --arg b "$b" --argjson i "$((n * 100 + i))" '{id: $i, created_at: "2026-11-23T10:\(10 + ($i % 100)):00Z", body: $b}'
  done | jq -s . >"$fx/comments-$n"
}
# comments_on_by <issue> <association> <body> [<association> <body>]...: the
# same, each with GitHub's author_association.
comments_on_by() {
  local n=$1 i=0
  shift
  while [ $# -ge 2 ]; do
    i=$((i + 1))
    jq -n --arg a "$1" --arg b "$2" --argjson i "$((n * 100 + i))" --argjson k "$i" '
      def two: tostring | if length < 2 then "0" + . else . end;
      {id: $i, created_at: "2026-11-23T11:\($k / 60 | floor | two):\($k % 60 | two)Z",
       author_association: $a, body: $b}'
    shift 2
  done | jq -s . >"$fx/comments-$n"
}
# sec: facts, then decide's one line.
sec() {
  "$SCRIPT" facts 0.150.0 "$P" >"$tmp/facts.json" 2>/dev/null
  out=$("$SCRIPT" decide "$tmp/facts.json" 2>/dev/null)
}
unreviewed="at the merged head (no passing security-verdict and no verified signed review); a Security RELEASE-OK for v0.150.0 at P $p12 overrides"
unchecked="have no verified CHECKED marker for the merge on main; a Security RELEASE-OK for v0.150.0 at P $p12 overrides"

sec_reset
: >"$GH_LOG"
sec
check 'cloud verdict only, no conditions: ship' SHIP "$out"
check 'the range is P back to where v0.149.0 meets main, newest first' "$P $W" "$(jq -r '[.security.merges[].sha] | join(" ")' "$tmp/facts.json")"
check 'the previous release is the newest vX.Y.Z tag below this version' '0.149.0' "$(jq -r .security.previous "$tmp/facts.json")"
check 'it reads main'"'"'s signers at the head it compared' yes "$(grep -qF "contents/ci/security/allowed_signers?ref=$H" "$GH_LOG" && echo yes || echo no)"
check 'nothing past the previous release is read' no "$(grep -qF "$V" "$GH_LOG" && echo yes || echo no)"
check 'with a verdict and no conditions, no PR comments are read' 0 "$(grep -c 'issues/4[0-9]/comments' "$GH_LOG" | tr -d ' ')"
check 'statuses are the full list, every page' yes "$(grep -qF -- "--paginate repos/made-up/repo/commits/$HP/statuses?per_page=100" "$GH_LOG" && echo yes || echo no)"

echo '[]' >"$fx/statuses-$HP"
sec
check 'missing review: no verdict, no marker refuses' "REFUSE Security has not reviewed #42 $unreviewed" "$out"
st security-verdict success someone | jq -s . >"$fx/statuses-$HP"
sec
check 'a verdict not posted by GitHub Actions does not count' "REFUSE Security has not reviewed #42 $unreviewed" "$out"
st security-verdict failure | jq -s . >"$fx/statuses-$HP"
sec
check 'a failed verdict does not count' "REFUSE Security has not reviewed #42 $unreviewed" "$out"
echo '[]' >"$fx/statuses-$HP"
comments_on 42 "$(marker dorkos-security-review "$(review_text 42 "$HP")")"
sec
check 'a verified signed review stands in for the verdict' SHIP "$out"
comments_on 42 "$(marker dorkos-security-review "$(review_text 42 "$HW")")"
sec
check 'a signed review for another head does not count' "REFUSE Security has not reviewed #42 $unreviewed" "$out"
comments_on 42 "$(marker dorkos-security-review "$(review_text 42 "$HP")" "$keys/other")"
sec
check 'a review signed by another key does not count' "REFUSE Security has not reviewed #42 $unreviewed" "$out"
check '... and the facts say why' 'comment 4201 does not verify against main'"'"'s key' "$(jq -r '.security.merges[0].reviewWhy' "$tmp/facts.json")"

sec_reset
st security-conditions pending | jq -s . >"$fx/statuses-$HP"
sec
check 'deleted marker: conditions, and no verdict or signed review left, refuses' "REFUSE Security has not reviewed #42 $unreviewed" "$out"

sec_reset
{ st security-verdict success; st security-conditions success; } | jq -s . >"$fx/statuses-$HP"
sec
check 'conditions without CHECKED refuse' "REFUSE the Security conditions on #42 $unchecked" "$out"
check '... read from the PR comments' yes "$(grep -qF 'issues/42/comments' "$GH_LOG" && echo yes || echo no)"
comments_on 42 "$(marker dorkos-security-checked "$(checked_text 42 "$P")")"
sec
check 'conditions with a valid CHECKED ship' SHIP "$out"
comments_on 42 "$(marker dorkos-security-checked "$(checked_text 41 "$P")")"
sec
check 'a CHECKED for the wrong PR refuses' "REFUSE the Security conditions on #42 $unchecked" "$out"
comments_on 42 "$(marker dorkos-security-checked "$(checked_text 42 "$HP")")"
sec
check 'a CHECKED for the wrong sha (the head, not the squash) refuses' "REFUSE the Security conditions on #42 $unchecked" "$out"
comments_on 42 "$(marker dorkos-security-checked "dorkos-security-checked v1 repo=other/repo pr=42 sha=$P")"
sec
check 'a CHECKED for another repo refuses' "REFUSE the Security conditions on #42 $unchecked" "$out"
comments_on 42 "$(marker dorkos-security-review "$(checked_text 42 "$P")")"
sec
check 'a CHECKED signed under the review namespace refuses' "REFUSE the Security conditions on #42 $unchecked" "$out"
check '... because it does not verify' 'comment 4201 does not verify against main'"'"'s key' "$(jq -r '.security.merges[0].checkedWhy' "$tmp/facts.json")"
comments_on 42 "$(marker dorkos-security-checked "$(checked_text 42 "$P")" "$keys/other")"
sec
check 'a CHECKED signed by another key refuses' "REFUSE the Security conditions on #42 $unchecked" "$out"
comments_on 42 "$(marker dorkos-security-checked "$(checked_text 42 "$P")" '' "$(checked_text 42 "$W")")"
sec
check 'a CHECKED whose signature is over other text refuses' "REFUSE the Security conditions on #42 $unchecked" "$out"
good=$(marker dorkos-security-checked "$(checked_text 42 "$P")")
comments_on 42 "$good" "<!-- $(checked_text 42 "$P")
-----BEGIN SSH SIGNATURE-----
AAAA
-----END SSH SIGNATURE-----
-->"
sec
check 'a newer junk CHECKED does not hide a valid one' SHIP "$out"
# However many comments repeat the first line: OWNER, MEMBER and COLLABORATOR
# comments first, then the rest, newest first, within a byte budget.
junk="<!-- $(checked_text 42 "$P")
-----BEGIN SSH SIGNATURE-----
AAAA
-----END SSH SIGNATURE-----
-->"
pairs=(MEMBER "$good")
for _ in $(seq 25); do pairs+=(NONE "$junk"); done
comments_on_by 42 "${pairs[@]}"
sec
check '25 newer junk CHECKED copies from anyone do not hide a MEMBER'"'"'s valid one' SHIP "$out"
pairs[0]=NONE
comments_on_by 42 "${pairs[@]}"
sec
check 'a valid CHECKED from anyone, older than 25 junk copies, is still found' SHIP "$out"
big="$junk
$(printf '%15000s' '')"
pairs=(NONE "$good")
for _ in $(seq 18); do pairs+=(NONE "$big"); done
comments_on_by 42 "${pairs[@]}"
sec
check 'junk past the byte budget: the valid CHECKED beyond it is not tried' "REFUSE the Security conditions on #42 $unchecked" "$out"
pairs[0]=OWNER
comments_on_by 42 "${pairs[@]}"
sec
check '... but from an OWNER it is tried first' SHIP "$out"

sec_reset
{ st security-verdict success; st security-conditions success; } | jq -s . >"$fx/statuses-$HW"
comments_on 42 "$(marker dorkos-security-checked "$(checked_text 41 "$W")")"
sec
check 'a valid CHECKED copied onto another PR refuses' "REFUSE the Security conditions on #41 $unchecked" "$out"
comments_on 41 "$(marker dorkos-security-checked "$(checked_text 41 "$W")")"
sec
check '... and counts on its own PR' SHIP "$out"

sec_reset
st security-conditions pending | jq -s . >"$fx/statuses-$P"
sec
check 'conditions posted on the squash commit count' "REFUSE the Security conditions on #42 $unchecked" "$out"
sec_reset
{ st security-verdict success '' 2026-11-23T12:00:00Z; st ci/other success '' 2026-11-23T11:00:00Z
  st security-conditions success '' 2026-11-23T09:00:00Z; } | jq -s . >"$fx/statuses-$HP"
sec
check 'a security-conditions status only in history still counts' "REFUSE the Security conditions on #42 $unchecked" "$out"

# --- RELEASE-OK, on the newest issues labelled release-ok ---
sec_reset
{ st security-verdict success; st security-conditions success; } | jq -s . >"$fx/statuses-$HP"
echo '[{"number":7},{"number":5},{"number":3}]' >"$fx/release-ok-issues"
comments_on 7 'not a marker'
comments_on 5 "$(marker dorkos-security-release-ok "$(ok_text 0.150.0 "$X")")"
sec
check 'a RELEASE-OK for a different P refuses' "REFUSE the Security conditions on #42 $unchecked" "$out"
comments_on 5 "$(marker dorkos-security-release-ok "$(ok_text 0.151.0 "$P")")"
sec
check 'a RELEASE-OK for a different version refuses' "REFUSE the Security conditions on #42 $unchecked" "$out"
comments_on 5 "$(marker dorkos-security-checked "$(ok_text 0.150.0 "$P")")"
sec
check 'a RELEASE-OK signed under another namespace refuses' "REFUSE the Security conditions on #42 $unchecked" "$out"
comments_on 5 "$(marker dorkos-security-release-ok "$(ok_text 0.150.0 "$P")" "$keys/other")"
sec
check 'a RELEASE-OK signed by another key refuses' "REFUSE the Security conditions on #42 $unchecked" "$out"
comments_on 5 "$(marker dorkos-security-release-ok "$(ok_text 0.150.0 "$P")")"
: >"$GH_LOG"
sec
check 'a matching RELEASE-OK ships, even with a CHECKED missing' SHIP "$out"
check '... the facts name where it was, and what it named' "{\"issue\":5,\"comment\":\"comment 501\",\"version\":\"0.150.0\",\"p\":\"$P\"}" "$(jq -c .security.releaseOk "$tmp/facts.json")"
check '... decide says so' "release-gate: Security's RELEASE-OK (issue #5, comment 501) stood in for the per-merge Security checks since the previous release (never for cherry-picks after P)" \
  "$("$SCRIPT" decide "$tmp/facts.json" 2>&1 >/dev/null | grep -F "RELEASE-OK")"
check '... and no merge is read' 0 "$(grep -c '/statuses' "$GH_LOG" | tr -d ' ')"
check 'it reads the 10 newest release-ok issues, open or closed' yes \
  "$(grep -qF 'issues?labels=release-ok&state=all&sort=created&direction=desc&per_page=10' "$GH_LOG" && echo yes || echo no)"
rm "$fx/comments-5"
sec
check 'an unreadable RELEASE-OK issue refuses' 'REFUSE unreadable: release-ok issues (Security RELEASE-OK, QA GO)' "$out"

# --- 5. QA's GO, on the same release-ok issues ---
sec_reset
: >"$GH_LOG"
sec
check 'a GO from a MEMBER for this version and P ships' SHIP "$out"
check '... the facts name where it was' "{\"issue\":3,\"comment\":\"comment 301\",\"version\":\"0.150.0\",\"p\":\"$P\"}" "$(jq -c .security.qaGo "$tmp/facts.json")"
check '... read from the issue comments' yes "$(grep -qF 'issues/3/comments' "$GH_LOG" && echo yes || echo no)"
nogo="REFUSE no QA GO for v0.150.0 at P $P; QA must post it for this exact version and full P on a release-ok issue, with its provenance line"
qa_go MEMBER "$(go_text 0.150.0 "$X")"
: >"$GH_LOG"
sec
check 'a GO for a later commit than P refuses, saying so' \
  "REFUSE no QA GO for v0.150.0 at P $P; QA's GO for v0.150.0 names ${X:0:12}, and this P is not after it (compare says behind), so it does not cover this release; QA must check this P, or the release must go back to ${X:0:12}" "$out"
check '... compared against P' yes "$(grep -qF "compare/$X...$P" "$GH_LOG" && echo yes || echo no)"
# The #5538 case: QA checked W, then #42 merged and P moved to it.
qa_go MEMBER "$(go_text 0.150.0 "$W")"
jq -nc --arg p "$P" '{status: "ahead", ahead_by: 1, behind_by: 0, commits: [{sha: $p, commit: {message: "fix(x): a thing (#42)\n\nbody"}}]}' >"$fx/compare-drift"
sec
check 'main moved past the commit QA checked: refuses, naming what merged after it' \
  "REFUSE no QA GO for v0.150.0 at P $P; QA's GO for v0.150.0 names ${W:0:12}, and main moved past it by 1 commit (#42), so it does not cover this release; QA must check this P, or the release must go back to ${W:0:12}" "$out"
check '... the facts say where QA checked and what moved' "${W} ahead [42]" "$(jq -r '.security.qaDrift | "\(.p) \(.status) \(.prs | tojson)"' "$tmp/facts.json")"
jq -nc '{status: "ahead", ahead_by: 3, behind_by: 0, commits: [{commit: {message: "a (#1)"}}, {commit: {message: "b, no PR"}}, {commit: {message: "c (#3)"}}]}' >"$fx/compare-drift"
sec
check '... counting every commit, naming every PR' \
  "REFUSE no QA GO for v0.150.0 at P $P; QA's GO for v0.150.0 names ${W:0:12}, and main moved past it by 3 commits (#1, #3), so it does not cover this release; QA must check this P, or the release must go back to ${W:0:12}" "$out"
qa_go MEMBER "$(printf '%s\n%s' "$(go_text 0.150.0 "$W")" "$(go_text 0.150.0 "$P")")"
sec
check 'a GO for the old commit beside one for this P: ships' SHIP "$out"
check '... no drift read' null "$(jq -c '.security.qaDrift' "$tmp/facts.json")"
qa_go MEMBER "$(go_text 0.151.0 "$W")"
sec
check 'a GO for another version at another commit is no drift' "$nogo" "$out"
qa_go MEMBER "$(go_text 0.150.0 "$W")"
rm "$fx/compare-drift"
sec
check 'an unreadable drift read refuses' 'REFUSE unreadable: QA GO: what moved since QA checked' "$out"
jq -nc '{status: "behind", ahead_by: 0, behind_by: 1, commits: []}' >"$fx/compare-drift"
qa_go MEMBER "$(go_text 0.150.0 "${P:0:12}")"
sec
check 'a GO for a short P refuses' "$nogo" "$out"
qa_go MEMBER "$(go_text 0.151.0 "$P")"
sec
check 'a GO for another version refuses' "$nogo" "$out"
qa_go MEMBER "dorkos-qa-go v1 repo=other/repo version=0.150.0 p=$P"
sec
check 'a GO for another repo refuses' "$nogo" "$out"
qa_go NONE "$(go_text 0.150.0 "$P")"
sec
check 'a GO from outside the repository refuses' "$nogo" "$out"
qa_go CONTRIBUTOR "$(go_text 0.150.0 "$P")"
sec
check 'a GO from a mere contributor refuses' "$nogo" "$out"
qa_go MEMBER "not yet: $(go_text 0.150.0 "$P")"
sec
check 'a GO inside a longer line refuses' "$nogo" "$out"
qa_go MEMBER "$(go_text 0.150.0 "$P") pending"
sec
check 'a GO with words after it refuses' "$nogo" "$out"
qa_go OWNER "$(printf 'QA checked it.\r\n  %s  \r\nThanks' "$(go_text 0.150.0 "$P")")"
sec
check 'a GO on its own line among others, from the OWNER, ships' SHIP "$out"
qa_go COLLABORATOR "$(go_text 0.150.0 "$P")"
sec
check 'a GO from a COLLABORATOR ships' SHIP "$out"
qa_go MEMBER "$(go_text 0.150.0 "$P")
$(printf 'x%.0s' $(seq 16400))"
sec
check 'a GO in a comment over 16384 characters is not read' "$nogo" "$out"
echo 'not json' >"$fx/release-ok-issues"
sec
check 'an unreadable release-ok issue list refuses' 'REFUSE unreadable: release-ok issues (Security RELEASE-OK, QA GO)' "$out"
echo '[{"number":3}]' >"$fx/release-ok-issues"
qa_go MEMBER "$(go_text 0.150.0 "$P")" ''
sec
check 'a GO with no provenance line refuses' "$nogo" "$out"
qa_go MEMBER "$(go_text 0.150.0 "$P")" "$(prov dork:agent:01KJXYKJYW4N8QGQ5W4GB6YM9J)"
sec
check 'a GO carrying another agent'"'"'s provenance line refuses' "$nogo" "$out"
qa_go MEMBER "$(go_text 0.150.0 "$P")" "$(prov "$QA" flow:provenance)"
sec
check 'the legacy flow:provenance name counts' SHIP "$out"
qa_go MEMBER "$(go_text 0.150.0 "$P")" "<!-- agent:provenance {\"agent\":\"$QA\" -->"
sec
check 'a provenance line that is not JSON refuses' "$nogo" "$out"
qa_go MEMBER "$(go_text 0.150.0 "$P")" "$(prov "$QA") and more"
sec
check 'a provenance line with words after it refuses' "$nogo" "$out"
qa_go MEMBER "$(go_text 0.150.0 "$P")" "signed: $(prov "$QA")"
sec
check 'a provenance line with words before it refuses' "$nogo" "$out"
qa_go MEMBER "$(go_text 0.150.0 "$P")" "  $(prov "$QA")  "
sec
check 'spaces around the provenance line are fine' SHIP "$out"
comments_on_by 3 MEMBER "$(go_text 0.150.0 "$P")" MEMBER "$(prov "$QA")"
sec
check 'the provenance line in another comment does not count' "$nogo" "$out"
echo '[]' >"$fx/release-ok-issues"
sec
check 'no release-ok issue: no GO, refuses' "$nogo" "$out"
echo '[{"number":5},{"number":3}]' >"$fx/release-ok-issues"
comments_on 5 'not a marker'
qa_go MEMBER "$(go_text 0.150.0 "$P")"
sec
check 'a GO on an older release-ok issue still counts' SHIP "$out"
rm "$fx/comments-3"
sec
check 'an unreadable release-ok issue refuses' 'REFUSE unreadable: release-ok issues (Security RELEASE-OK, QA GO)' "$out"

# --- a rollback reuses the GO of the version that shipped from P ---
sec_reset
jq -nc --arg p "$P" '{merge_base_commit: {sha: $p}}' >"$fx/compare-mainbase"
qa_go MEMBER "$(go_text 0.148.0 "$P")"
: >"$GH_LOG"
sec
check 'a GO for v0.148.0 at P, which v0.148.0 shipped from, ships' SHIP "$out"
check '... the facts name the version and where it shipped from' "0.148.0 $P" "$(jq -r '.security.qaGo | "\(.version) \(.shipped)"' "$tmp/facts.json")"
check '... read from the tag, where it meets main' yes "$(grep -qF "compare/main...$S" "$GH_LOG" && echo yes || echo no)"
jq -nc --arg x "$X" '{merge_base_commit: {sha: $x}}' >"$fx/compare-mainbase"
sec
check 'a fresh rollback build: v0.148.0 shipped from another commit, so a new GO is needed' "$nogo" "$out"
jq -nc --arg p "$P" '{merge_base_commit: {sha: $p}}' >"$fx/compare-mainbase"
qa_go MEMBER "$(go_text 0.147.0 "$P")"
sec
check 'a GO for a version that never shipped refuses' "$nogo" "$out"
qa_go MEMBER "$(go_text 0.151.0 "$P")"
sec
check 'a GO for a newer version refuses' "$nogo" "$out"
qa_go NONE "$(go_text 0.148.0 "$P")"
sec
check 'a reused GO still needs a member to have posted it' "$nogo" "$out"
qa_go MEMBER "$(go_text 0.148.0 "$P")"
rm "$fx/compare-mainbase"
sec
check 'an unreadable tag base refuses' 'REFUSE unreadable: QA GO: where v0.148.0 shipped from' "$out"
qa_go MEMBER "$(go_text 0.150.0 "$P")"
sec
check 'the exact GO needs no tag read' SHIP "$out"

# --- 5. a green release-qa run, through facts (DOR-5740) ---
# runs <edit>: release-qa.yml's runs as the API lists them, one green run for
# v0.150.0 at P and release-branch tip T from main, edited.
qa_runs_fx() {
  jq -nc --arg p "$P" --arg t "$T" '{total_count: 1, workflow_runs: [{id: 900, name: "release-qa",
    path: ".github/workflows/release-qa.yml", head_branch: "main", event: "workflow_dispatch",
    status: "completed", conclusion: "success", display_title: ("release-qa v0.150.0 " + $p + " " + $t),
    created_at: "2026-11-23T11:00:00Z", repository: {full_name: "made-up/repo"}}]}' |
    jq -c --arg x "$X" --arg h "$H" "${1:-.}" >"$fx/runs-release-qa.yml"
}
# secq: facts asked about the release-branch tip T (only the release commit
# after P), as the TAG and Release Publish gates ask, then decide's one line.
secq() {
  jq -nc --arg t "$T" '{status: "ahead", ahead_by: 1, behind_by: 0,
    commits: [{sha: $t, commit: {message: "chore(release): v0.150.0\n\nversion files"}}]}' >"$fx/compare-rel"
  "$SCRIPT" facts 0.150.0 "$P" "$T" >"$tmp/facts.json" 2>/dev/null
  out=$("$SCRIPT" decide "$tmp/facts.json" 2>/dev/null)
}
sec_reset
echo '[]' >"$fx/comments-3"
qa_runs_fx
: >"$GH_LOG"
secq
check 'no GO comment, a green release-qa run for this version, P and tip: ship' SHIP "$out"
check '... read from its dispatches on main' yes \
  "$(grep -qF 'repos/made-up/repo/actions/workflows/release-qa.yml/runs?event=workflow_dispatch&branch=main&per_page=100' "$GH_LOG" && echo yes || echo no)"
check '... the facts keep each field decide checks' \
  "[{\"id\":900,\"path\":\".github/workflows/release-qa.yml\",\"head_branch\":\"main\",\"event\":\"workflow_dispatch\",\"status\":\"completed\",\"conclusion\":\"success\",\"display_title\":\"release-qa v0.150.0 $P $T\",\"created_at\":\"2026-11-23T11:00:00Z\",\"repository\":\"made-up/repo\"}]" \
  "$(jq -c .security.qaRuns "$tmp/facts.json")"
check '... and the repository it read' made-up/repo "$(jq -r .repo "$tmp/facts.json")"
sec
check 'the same green run with no tip (the cut) is no GO' "$nogo" "$out"
qa_runs_fx '.workflow_runs[0].display_title = "release-qa v0.150.0 " + .workflow_runs[0].display_title[20:60] + " " + $h'
secq
check 'a green run for an older tip is no GO' "$nogo" "$out"
qa_runs_fx '.workflow_runs[0].repository.full_name = "stranger/repo"'
secq
check 'a run from another repository is no GO' "$nogo" "$out"
qa_runs_fx '.workflow_runs[0].conclusion = "failure"'
secq
check 'a failed run is no GO' "$nogo" "$out"
rm "$fx/runs-release-qa.yml"
secq
check 'unreadable release-qa runs refuse as an unreadable GO' 'REFUSE unreadable: QA GO: release-qa runs' "$out"
echo '{"total_count":0}' >"$fx/runs-release-qa.yml"
secq
check 'a run list with no runs field is unreadable too' 'REFUSE unreadable: QA GO: release-qa runs' "$out"
qa_go MEMBER "$(go_text 0.150.0 "$P")"
: >"$GH_LOG"
secq
check 'a GO comment still ships, the runs unread' "SHIP no" \
  "$out $(grep -qF 'release-qa.yml' "$GH_LOG" && echo yes || echo no)"
# qa-run, for daily-release.sh: the newest run for this version, P and tip.
qa_runs_fx
check 'qa-run: a green run' success "$("$SCRIPT" qa-run 0.150.0 "$P" "$T" 2>/dev/null)"
qa_runs_fx '.workflow_runs[0] |= (.status = "in_progress" | .conclusion = null)'
check 'qa-run: a running run' pending "$("$SCRIPT" qa-run 0.150.0 "$P" "$T" 2>/dev/null)"
qa_runs_fx '.workflow_runs[0].conclusion = "cancelled"'
check 'qa-run: a cancelled run is a failure' failure "$("$SCRIPT" qa-run 0.150.0 "$P" "$T" 2>/dev/null)"
qa_runs_fx '.workflow_runs += [.workflow_runs[0] | .id = 901 | .created_at = "2026-11-23T12:00:00Z" | .conclusion = "failure"]'
check 'qa-run: the newest run counts' failure "$("$SCRIPT" qa-run 0.150.0 "$P" "$T" 2>/dev/null)"
qa_runs_fx '.workflow_runs[0].display_title = "release-qa v0.150.0 " + $x + " " + .workflow_runs[0].display_title[61:]'
check 'qa-run: a run for another P is none' none "$("$SCRIPT" qa-run 0.150.0 "$P" "$T" 2>/dev/null)"
# A pick moved the tip after a green run: that run is not this tip's, so the
# release dispatches a new one (none), never a failure.
qa_runs_fx
check 'qa-run: a green run for an older tip is none' none "$("$SCRIPT" qa-run 0.150.0 "$P" "$H" 2>/dev/null)"
qa_runs_fx '.workflow_runs[0].conclusion = "failure"'
check 'qa-run: a failed run for an older tip is none too' none "$("$SCRIPT" qa-run 0.150.0 "$P" "$H" 2>/dev/null)"
qa_runs_fx '.workflow_runs[0].event = "pull_request"'
check 'qa-run: a pull request run is none' none "$("$SCRIPT" qa-run 0.150.0 "$P" "$T" 2>/dev/null)"
rm "$fx/runs-release-qa.yml"
"$SCRIPT" qa-run 0.150.0 "$P" "$T" >/dev/null 2>&1
check 'qa-run: unreadable runs exit 2' 2 "$?"
"$SCRIPT" qa-run 0.150.0 "${P:0:12}" "$T" >/dev/null 2>&1
check 'qa-run: a short P is a usage error' 2 "$?"
"$SCRIPT" qa-run 0.150.0 "$P" "${T:0:12}" >/dev/null 2>&1
check 'qa-run: a short tip is a usage error' 2 "$?"
"$SCRIPT" qa-run 0.150.0 "$P" >/dev/null 2>&1
check 'qa-run: no tip is a usage error' 2 "$?"
echo '{"total_count":0,"workflow_runs":[]}' >"$fx/runs-release-qa.yml"

# --- 4. pr-gates, through facts ---
sec_reset
: >"$GH_LOG"
sec
check 'pr-gates passed on every head: ship' SHIP "$out"
check 'it reads pr-gates from GitHub Actions at the merged head' yes \
  "$(grep -qF "commits/$HP/check-runs?check_name=pr-gates&app_id=15368&filter=all" "$GH_LOG" && echo yes || echo no)"
check '... for every merge in the range' yes "$(grep -qF "commits/$HW/check-runs?check_name=pr-gates" "$GH_LOG" && echo yes || echo no)"
fgated="REFUSE no passing pr-gates at the merged head of #42, so it may have merged outside the merge queue; a Security RELEASE-OK for v0.150.0 at P $p12 overrides"
gates >"$fx/prgates-$HP"
sec
check 'a PR merged outside the queue (no pr-gates at its head) refuses' "$fgated" "$out"
gates failure >"$fx/prgates-$HP"
sec
check 'a failed pr-gates refuses' "$fgated" "$out"
gates success failure >"$fx/prgates-$HP"
sec
check 'one copy passed, another failed: refuses' "$fgated" "$out"
jq -nc '{total_count: 2, check_runs: [{id: 1, status: "completed", conclusion: "failure", check_suite: {id: 1}},
  {id: 2, status: "completed", conclusion: "success", check_suite: {id: 1}}]}' >"$fx/prgates-$HP"
sec
check 'a re-run that passed counts' SHIP "$out"
jq -nc '{total_count: 1, check_runs: [{id: 1, status: "in_progress", conclusion: null, check_suite: {id: 1}}]}' >"$fx/prgates-$HP"
sec
check 'a pr-gates still running refuses' "$fgated" "$out"
rm "$fx/prgates-$HP"
sec
check 'an unreadable pr-gates read refuses' 'REFUSE unreadable: Security: #42 pr-gates' "$out"
echo '[{"number":5},{"number":3}]' >"$fx/release-ok-issues"
comments_on 5 "$(marker dorkos-security-release-ok "$(ok_text 0.150.0 "$P")")"
gates >"$fx/prgates-$HP"
sec
check 'a RELEASE-OK stands in for a merge outside the queue (b1)' SHIP "$out"

# --- 4. an exact auto-revert, through facts ---
# P's PR #42 is the merge-tail app's auto-revert of W (#41), with no sign-off.
# Main's exact-revert-check.sh, as the contents API serves it, is a stub here
# that logs its arguments and answers REVERT_OUT with exit REVERT_RC.
cat >"$tmp/erc-stub" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$REVERT_LOG"
[ -z "${REVERT_OUT:-}" ] || printf '%s\n' "$REVERT_OUT"
exit "${REVERT_RC:-1}"
EOF
erc_serve() { jq -nc --arg c "$(base64 <"$tmp/erc-stub" | tr -d '\n')" '{content: ($c | .[0:60] + "\n" + .[60:])}' >"$fx/exact-revert"; }
anc() { jq -nc --arg s "$3" '{status: $s}' >"$fx/anc-$1-$2"; }
# rsec <exit> <line>: facts and decide, with the stub answering <line>, exit <exit>.
rsec() {
  : >"$tmp/revert.log"
  REVERT_RC=$1 REVERT_OUT=$2 REVERT_LOG=$tmp/revert.log "$SCRIPT" facts 0.150.0 "$P" >"$tmp/facts.json" 2>/dev/null
  out=$("$SCRIPT" decide "$tmp/facts.json" 2>/dev/null)
}
revert_reset() {
  sec_reset
  merged 42 "$P" "$HP" 'dorkos-merge-tail[bot]' Bot "auto-revert/${W:0:12}" >"$fx/pulls"
  echo '[]' >"$fx/statuses-$HP"
  erc_serve
  anc "$W" "$P" ahead
  anc "$W" "$R" diverged
}
W12=${W:0:12}
ok_line="exact-revert $W pr=41 head=$HP merge=$P"
revert_reset
: >"$GH_LOG"
rsec 0 "$ok_line"
check 'an exact auto-revert of a reviewed merge in the range ships, through facts' SHIP "$out"
check "it runs main's exact-revert-check.sh, read at the head it compared" yes \
  "$(grep -qF "contents/scripts/ci/exact-revert-check.sh?ref=$H" "$GH_LOG" && echo yes || echo no)"
check '... once, asking about the PR, its merged head and its squash on main' "42 $HP $P" "$(cat "$tmp/revert.log")"
check 'the facts record what it reverts' "{\"exact\":true,\"of\":\"$W\",\"ofPr\":41,\"ancestor\":true,\"beforeBase\":false}" \
  "$(jq -c '.security.merges[0].revert' "$tmp/facts.json")"
check 'it asks GitHub whether S is in P history and in the previous release' yes \
  "$(grep -qF "compare/$W...$P?per_page=1" "$GH_LOG" && grep -qF "compare/$W...$R?per_page=1" "$GH_LOG" && echo yes || echo no)"
check 'facts makes no write call, with a revert too' no "$(grep -qE -- '--method|-X |-f |--field|--input' "$GH_LOG" && echo yes || echo no)"
rsec 1 "not-exact-revert: ${P:0:10} is not exactly the revert of ${W:0:10} on ${V:0:10} (its tree differs)"
check 'the check says not exact: refused as unreviewed' "REFUSE Security has not reviewed #42 $unreviewed" "$out"
check '... and the facts keep its reason' "${P:0:10} is not exactly the revert of ${W:0:10} on ${V:0:10} (its tree differs)" \
  "$(jq -r '.security.merges[0].revert.why' "$tmp/facts.json")"
rsec 2 ''
check 'the check could not decide: refused, naming the PR' 'REFUSE unreadable: Security: #42 exact-revert check' "$out"
rsec 0 "exact-revert $W pr=41 head=$HW merge=$P"
check 'a line naming another head: refused, naming the PR' 'REFUSE unreadable: Security: #42 exact-revert check' "$out"
rsec 0 "exact-revert $W pr=41 head=$HP merge=$W"
check 'a line naming another squash: refused' 'REFUSE unreadable: Security: #42 exact-revert check' "$out"
rsec 0 "exact-revert $W pr=41 head=$HP"
check "pr-gates' line, with no merge commit checked: refused" 'REFUSE unreadable: Security: #42 exact-revert check' "$out"
rsec 0 "$ok_line
exact-revert $W pr=41 head=$HP merge=$P"
check 'two lines: refused' 'REFUSE unreadable: Security: #42 exact-revert check' "$out"
rm "$fx/exact-revert"
rsec 0 "$ok_line"
check "main's check unreadable: refused, naming the PR" 'REFUSE unreadable: Security: #42 exact-revert check' "$out"
check '... and nothing else is run in its place' '' "$(cat "$tmp/revert.log")"
erc_serve
rm "$fx/anc-$W-$R"
rsec 0 "$ok_line"
check 'whether S is in the previous release, unreadable: refused' 'REFUSE unreadable: Security: #42 exact-revert check' "$out"
anc "$W" "$R" diverged
anc "$W" "$P" behind
rsec 0 "$ok_line"
check 'S not in P history: refused' \
  "REFUSE Security has not reviewed #42 at the merged head (no passing security-verdict and no verified signed review); #42 is an exact revert of $W12 (#41), which is not in P history; a Security RELEASE-OK for v0.150.0 at P $p12 overrides" "$out"
anc "$W" "$P" ahead
echo '[]' >"$fx/statuses-$HW"
rsec 0 "$ok_line"
check 'a revert of a merge with no review of its own: refused, naming both' \
  "REFUSE Security has not reviewed #42, #41 at the merged head (no passing security-verdict and no verified signed review); #42 is an exact revert of $W12 (#41), which is neither a merge Security reviewed in this range nor in the previous release; a Security RELEASE-OK for v0.150.0 at P $p12 overrides" "$out"
st security-verdict success | jq -s . >"$fx/statuses-$HW"
# S (v0.148.0's commit) is in the previous release's history.
anc "$S" "$P" ahead
anc "$S" "$R" ahead
rsec 0 "exact-revert $S pr=30 head=$HP merge=$P"
check 'a revert of a commit in the previous release ships' SHIP "$out"
anc "$S" "$R" diverged
rsec 0 "exact-revert $S pr=30 head=$HP merge=$P"
check 'a revert of a commit neither in the range nor in the previous release: refused' \
  "REFUSE Security has not reviewed #42 at the merged head (no passing security-verdict and no verified signed review); #42 is an exact revert of ${S:0:12} (#30), which is neither a merge Security reviewed in this range nor in the previous release; a Security RELEASE-OK for v0.150.0 at P $p12 overrides" "$out"
# Revert-looking PRs that are not the app's auto-revert are never asked.
merged 42 "$P" "$HP" someone User "auto-revert/${W:0:12}" >"$fx/pulls"
rsec 0 "$ok_line"
check 'a person'"'"'s auto-revert branch: refused as unreviewed' "REFUSE Security has not reviewed #42 $unreviewed" "$out"
check '... and the check is not asked' '' "$(cat "$tmp/revert.log")"
merged 42 "$P" "$HP" 'dorkos-merge-tail[bot]' User "auto-revert/${W:0:12}" >"$fx/pulls"
rsec 0 "$ok_line"
check 'a user named like the app: refused, not asked' "REFUSE Security has not reviewed #42 $unreviewed " "$out $(cat "$tmp/revert.log")"
merged 42 "$P" "$HP" 'dorkos-merge-tail[bot]' Bot "revert-${W:0:12}" >"$fx/pulls"
rsec 0 "$ok_line"
check 'the app from another branch: refused, not asked' "REFUSE Security has not reviewed #42 $unreviewed " "$out $(cat "$tmp/revert.log")"
jq -c '.[1].head.repo.full_name = "someone/fork"' "$fx/pulls" >"$fx/pulls.x" && mv "$fx/pulls.x" "$fx/pulls"
revert_reset
jq -c '.[1].head.repo.full_name = "someone/fork"' "$fx/pulls" >"$fx/pulls.x" && mv "$fx/pulls.x" "$fx/pulls"
rsec 0 "$ok_line"
check 'an auto-revert branch from a fork: refused, not asked' "REFUSE Security has not reviewed #42 $unreviewed " "$out $(cat "$tmp/revert.log")"
revert_reset
st security-verdict success | jq -s . >"$fx/statuses-$HP"
rsec 0 "$ok_line"
check 'an auto-revert with a verdict of its own: the check is not asked' "SHIP " "$out $(cat "$tmp/revert.log")"
merged 42 "$P" "$HP" >"$fx/pulls"
rm -f "$fx/exact-revert" "$fx"/anc-*

# --- the back-merge, no PR, and reads that fail ---
sec_reset
merged 41 "$W" "$HW" 'dorkos-merge-tail[bot]' Bot release-backmerge/v0.149.0 >"$fx/pulls-$W"
echo '[]' >"$fx/statuses-$HW"
: >"$GH_LOG"
sec
check 'the back-merge with no marker ships' SHIP "$out"
check '... unread' no "$(grep -qF "$HW" "$GH_LOG" && echo yes || echo no)"
merged 41 "$W" "$HW" 'dorkos-merge-tail[bot]' User release-backmerge/v0.149.0 >"$fx/pulls-$W"
sec
check 'a user named like the app is no back-merge' "REFUSE Security has not reviewed #41 $unreviewed" "$out"
merged 41 "$W" "$HW" 'dorkos-merge-tail[bot]' Bot feat/x >"$fx/pulls-$W"
sec
check 'the app from another branch is no back-merge' "REFUSE Security has not reviewed #41 $unreviewed" "$out"

sec_reset
jq -c '.[1].merge_commit_sha = "0000000000000000000000000000000000000000"' "$fx/pulls-$W" >"$fx/pulls-$W.x" && mv "$fx/pulls-$W.x" "$fx/pulls-$W"
sec
check 'the subject (#41) finds the PR when the merge sha differs' SHIP "$out"
echo '[]' >"$fx/pulls-$W"
sec
check 'a main commit with no merged PR refuses' "REFUSE main commit ${W:0:12} since v0.149.0 has no merged pull request, so the Security review of it cannot be checked" "$out"

sec_reset
MAX_SECURITY_MERGES=1 "$SCRIPT" facts 0.150.0 "$P" >"$tmp/facts.json" 2>/dev/null
check 'a range longer than the gate reads refuses' \
  "REFUSE the range since v0.149.0 holds 2 merges, more than the gate reads; a Security RELEASE-OK for v0.150.0 at P $p12 covers it" \
  "$("$SCRIPT" decide "$tmp/facts.json" 2>/dev/null)"

rm "$fx/statuses-$HP"
sec
check 'unreadable statuses refuse' 'REFUSE unreadable: Security: #42 statuses' "$out"
sec_reset
mv "$fx/signers" "$fx/signers.ok"
sec
check 'unreadable signers refuse' 'REFUSE unreadable: Security signers' "$out"
mv "$fx/signers.ok" "$fx/signers"
jq -nc '{object: {type: "tag", sha: "7777777777777777777777777777777777777777"}}' >"$fx/tagref"
jq -nc --arg r "$R" '{object: {type: "commit", sha: $r}}' >"$fx/tagobj"
sec
check 'an annotated tag is read through to its commit' SHIP "$out"
jq -nc --arg r "$R" '{object: {type: "commit", sha: $r}}' >"$fx/tagref"
cp "$fx/tags" "$fx/tags.ok"
echo '[{"ref":"refs/tags/v0.150.0"}]' >"$fx/tags"
sec
check 'no tag below this version refuses' 'REFUSE unreadable: Security: previous release tag' "$out"
mv "$fx/tags.ok" "$fx/tags"
cp "$fx/compare-sec" "$fx/compare-sec.ok"
jq -c '.ahead_by = 3' "$fx/compare-sec.ok" >"$fx/compare-sec"
sec
check 'a short range read refuses' 'REFUSE unreadable: Security: merges since the previous release' "$out"
mv "$fx/compare-sec.ok" "$fx/compare-sec"
sec_reset
sec
# --- the previous release's tag on its own release branch ---
sec_reset
sec
check 'the previous tag sits off main: its compare to P says diverged' diverged "$(jq -r .status "$fx/compare-sec")"
check '... the range is still every merge from where it meets main to P' "$P $W" "$(jq -r '[.security.merges[].sha] | join(" ")' "$tmp/facts.json")"
check '... and with clean merges ships' SHIP "$out"

# --- cherry-picks on the release branch after P (Release Publish passes the tip) ---
# rel <commit json>...: P..T on the release branch, oldest first, then the release commit T.
rel() {
  jq -nc --arg t "$T" '[inputs] + [{sha: $t, commit: {message: "chore(release): v0.150.0\n\nversion files"}}]
    | {status: "ahead", ahead_by: length, behind_by: 0, commits: .}' < <(printf '%s\n' "$@") >"$fx/compare-rel"
}
# pick <sha> <message>: one commit on the release branch.
pick() { jq -nc --arg s "$1" --arg m "$2" '{sha: $s, commit: {message: $m}}'; }
picked="fix(m): a later fix (#47)

(cherry picked from commit $M)"
# sect: facts with the release-branch tip, then decide's one line.
sect() {
  "$SCRIPT" facts 0.150.0 "$P" "$T" >"$tmp/facts.json" 2>/dev/null
  out=$("$SCRIPT" decide "$tmp/facts.json" 2>/dev/null)
}
pick_reset() {
  sec_reset
  merged 47 "$M" "$HM" >"$fx/pulls-$M"
  st security-verdict success | jq -s . >"$fx/statuses-$HM"
  gates success >"$fx/prgates-$HM"
  echo '[]' >"$fx/statuses-$M"
  echo '[]' >"$fx/comments-47"
  rel "$(pick "$K" "$picked")"
}
k12=${K:0:12}
# A RELEASE-OK never covers a pick, so a pick's refusal offers none.
nocover="a RELEASE-OK never covers cherry-picks after P"
unreviewed_pick="at the merged head (no passing security-verdict and no verified signed review); $nocover"
unchecked_pick="have no verified CHECKED marker for the merge on main; $nocover"

pick_reset
: >"$GH_LOG"
sec
check 'no tip (the cut): unchanged, ships' SHIP "$out"
check '... no tip and no picks in the facts' '[null,null]' "$(jq -c '[.security.tip, .security.picks]' "$tmp/facts.json")"
check '... and the release branch is not read' no "$(grep -qF "compare/$P...$T" "$GH_LOG" && echo yes || echo no)"
rel
sect
check 'a tip holding only the release commit ships' SHIP "$out"
check '... with no picks' '[]' "$(jq -c .security.picks "$tmp/facts.json")"
rel "$(pick "$K" "$picked")"
: >"$GH_LOG"
sect
check 'a pick whose source PR has a verdict and no conditions ships' SHIP "$out"
check '... the facts tie the pick to its source and PR' "$K $M 47" "$(jq -r '.security.picks[0] | "\(.pick) \(.sha) \(.pr)"' "$tmp/facts.json")"
check '... read from the release branch after P' yes "$(grep -qF "compare/$P...$T" "$GH_LOG" && echo yes || echo no)"
echo '[]' >"$fx/statuses-$HM"
sect
check 'a pick whose source PR has no review refuses' "REFUSE Security has not reviewed #47 (picked as $k12) $unreviewed_pick" "$out"
comments_on 47 "$(marker dorkos-security-review "$(review_text 47 "$HM")")"
sect
check '... a verified signed review at its merged head ships' SHIP "$out"

pick_reset
{ st security-verdict success; st security-conditions success; } | jq -s . >"$fx/statuses-$HM"
sect
check 'a pick whose source carried conditions, with no CHECKED, refuses' "REFUSE the Security conditions on #47 (picked as $k12) $unchecked_pick" "$out"
comments_on 47 "$(marker dorkos-security-checked "$(checked_text 47 "$K")")"
sect
check '... a CHECKED for the pick, not the source squash, refuses' "REFUSE the Security conditions on #47 (picked as $k12) $unchecked_pick" "$out"
comments_on 47 "$(marker dorkos-security-checked "$(checked_text 47 "$M")")"
sect
check '... a valid CHECKED for the source squash on main ships' SHIP "$out"
pick_reset
st security-conditions pending | jq -s . >"$fx/statuses-$M"
sect
check 'conditions posted on the source squash count' "REFUSE the Security conditions on #47 (picked as $k12) $unchecked_pick" "$out"

nosource="REFUSE release-branch commit $k12 after P is neither the release commit nor a cherry-pick with exactly one (cherry picked from commit <sha>) line, so the Security review of it cannot be checked; $nocover"
pick_reset
rel "$(pick "$K" "fix(m): a later fix (#47)")"
sect
check 'a commit with no source line refuses' "$nosource" "$out"
rel "$(pick "$K" "$picked
(cherry picked from commit $W)")"
sect
check 'a commit naming two sources refuses' "$nosource" "$out"
rel "$(pick "$K" "fix(m): (cherry picked from commit $M)")"
sect
check 'a source named mid-line is no source line' "$nosource" "$out"
rel "$(pick "$K" "chore(release): v0.151.0")"
sect
check 'a release commit for another version is not skipped' "$nosource" "$out"
rel "$(pick "$K" "$picked")"
rm "$fx/pulls-$M"
sect
check 'a source with no merged PR refuses' "REFUSE cherry-pick $k12 names source ${M:0:12}, which is no merged pull request's squash on main, so the Security review of it cannot be checked; $nocover" "$out"
merged 47 "$M" "$HM" | jq -c '.[1].base.ref = "release/v0.149.0"' >"$fx/pulls-$M"
sect
check 'a source merged into another branch is no source on main' "REFUSE cherry-pick $k12 names source ${M:0:12}, which is no merged pull request's squash on main, so the Security review of it cannot be checked; $nocover" "$out"

pick_reset
jq -c '.status = "diverged" | .behind_by = 1' "$fx/compare-rel" >"$fx/compare-rel.x" && mv "$fx/compare-rel.x" "$fx/compare-rel"
sect
check 'a tip that is not ahead of P refuses' 'REFUSE unreadable: Security: the release branch after P' "$out"
rm "$fx/compare-rel"
sect
check 'an unreadable release branch refuses' 'REFUSE unreadable: Security: the release branch after P' "$out"
pick_reset
rm "$fx/statuses-$HM"
sect
check "an unreadable pick source's statuses refuse" 'REFUSE unreadable: Security: #47 statuses' "$out"

pick_reset
echo '[]' >"$fx/statuses-$HM"
echo '[{"number":5},{"number":3}]' >"$fx/release-ok-issues"
comments_on 5 "$(marker dorkos-security-release-ok "$(ok_text 0.150.0 "$X")")"
sect
check 'a RELEASE-OK naming another P does not cover a failing pick' "REFUSE Security has not reviewed #47 (picked as $k12) $unreviewed_pick" "$out"
comments_on 5 "$(marker dorkos-security-release-ok "$(ok_text 0.150.0 "$P")")"
: >"$GH_LOG"
sect
check 'a RELEASE-OK naming this P does not cover a failing pick' "REFUSE Security has not reviewed #47 (picked as $k12) $unreviewed_pick" "$out"
check '... the picks are read and checked anyway' "$K $M" "$(jq -r '.security.picks[0] | "\(.pick) \(.sha)"' "$tmp/facts.json")"
check '... the facts still name the RELEASE-OK' 'issue 5, comment 501' "$(jq -r '.security.releaseOk | "issue \(.issue), \(.comment)"' "$tmp/facts.json")"
# Rule 6 (DOR-5741): a RELEASE-OK never stands in for the PM GO, so the range
# is read for it alone, never for rule 4 (no merge's statuses).
check '... the range since the previous release is read for the PM GO alone' "yes no" \
  "$(grep -qF "compare/$R..." "$GH_LOG" && echo yes || echo no) $(grep -qE "commits/($HP|$HW)/statuses" "$GH_LOG" && echo yes || echo no)"
st security-verdict success | jq -s . >"$fx/statuses-$HM"
echo '[]' >"$fx/statuses-$HP"
sect
check 'a RELEASE-OK covers a failing merge in the range, with the picks clean' SHIP "$out"
check '... and decide says what it stood in for' \
  "release-gate: Security's RELEASE-OK (issue #5, comment 501) stood in for the per-merge Security checks since the previous release (never for cherry-picks after P)" \
  "$("$SCRIPT" decide "$tmp/facts.json" 2>&1 >/dev/null | grep -F "RELEASE-OK")"
{ st security-verdict success; st security-conditions success; } | jq -s . >"$fx/statuses-$HM"
sect
check 'with a RELEASE-OK, a pick whose source carried conditions and has no CHECKED refuses' \
  "REFUSE the Security conditions on #47 (picked as $k12) $unchecked_pick" "$out"
comments_on 47 "$(marker dorkos-security-checked "$(checked_text 47 "$M")")"
sect
check 'with a RELEASE-OK, a pick with conditions and a valid CHECKED for its source ships' SHIP "$out"
rel "$(pick "$K" "no source")"
sect
check 'with a RELEASE-OK, a commit with no source line still refuses' \
  "REFUSE release-branch commit $k12 after P is neither the release commit nor a cherry-pick with exactly one (cherry picked from commit <sha>) line, so the Security review of it cannot be checked; $nocover" "$out"
pick_reset
echo '[{"number":5},{"number":3}]' >"$fx/release-ok-issues"
comments_on 5 "$(marker dorkos-security-release-ok "$(ok_text 0.150.0 "$P")")"
gates >"$fx/prgates-$HM"
sect
check 'with a RELEASE-OK, a pick whose source merged outside the queue refuses' \
  "REFUSE no passing pr-gates at the merged head of #47 (picked as $k12), so it may have merged outside the merge queue; $nocover" "$out"
pick_reset
rel "$(pick "$K" "$picked")" "$(pick "$X" "no source")"
MAX_SECURITY_MERGES=2 "$SCRIPT" facts 0.150.0 "$P" "$T" >"$tmp/facts.json" 2>/dev/null
check 'picks count toward the most the gate reads' \
  "REFUSE the range since v0.149.0 holds 4 merges, more than the gate reads; a Security RELEASE-OK for v0.150.0 at P $p12 covers it" \
  "$("$SCRIPT" decide "$tmp/facts.json" 2>/dev/null)"
pick_reset
echo '[{"number":5},{"number":3}]' >"$fx/release-ok-issues"
comments_on 5 "$(marker dorkos-security-release-ok "$(ok_text 0.150.0 "$P")")"
rel "$(pick "$K" "$picked")" "$(pick "$X" "$picked")"
MAX_SECURITY_MERGES=1 "$SCRIPT" facts 0.150.0 "$P" "$T" >"$tmp/facts.json" 2>/dev/null
check 'with a RELEASE-OK, picks past the most the gate reads still refuse' \
  "REFUSE the release branch after P holds 2 cherry-picks, more than the gate reads; $nocover" \
  "$("$SCRIPT" decide "$tmp/facts.json" 2>/dev/null)"
sec_reset
sec

check 'restored fixtures ship again' SHIP "$out"
check 'rule 4 makes no write call' no "$(grep -qE -- '--method|-X |-f |--field|--input' "$GH_LOG" && echo yes || echo no)"
check 'rule 4 reads name github.com' 0 "$(grep -cv -- '--hostname github.com ' "$GH_LOG" | tr -d ' ')"

# --- 6. the PM GO on PM-owned text (DOR-5741, decide) ---
PM=dork:agent:01M57KGE3B5S52KHV32HQJK6R8
pmtext='{cases: ["privacy-telemetry"], paths: ["apps/site/src/app/(public)/privacy/page.tsx"], gos: []}'
nopm="REFUSE no PM GO for #42 at its merged head $HP (PM text: privacy-telemetry), merged as $P; the PM posts \`dorkos-pm-go v1 repo=made-up/repo pr=42 head=$HP\` on #42 with its provenance line, or the cut takes a P before $p12"
# dpm <jq>: the base facts, P's merge (#42) touching PM text with no GO, then <jq>.
dpm() { d ".repo = \"made-up/repo\" | .security.merges[0].pm = $pmtext | ${1:-.}"; }
d '.repo = "made-up/repo" | .security.merges[0].pm = null'
check 'rule 6: a merge that touches no PM text ships' SHIP "$out"
dpm
check 'rule 6: PM text with no PM GO refuses, naming the PR, its head and its squash' "$nopm" "$out"
dpm ".security.merges[0].pm.gos = [{pr: 42, head: \"$HP\", comment: \"comment 4201\"}]"
check 'rule 6: a PM GO at the merged head ships' SHIP "$out"
check '... and decide names it' "release-gate: the PM's GO (comment 4201) covers the PM text in #42 at its merged head $HP" \
  "$("$SCRIPT" decide "$tmp/f.json" 2>&1 >/dev/null | grep -F "PM's GO")"
dpm ".security.merges[0].pm.gos = [{pr: 42, head: \"$HW\", comment: \"comment 4201\"}]"
check 'rule 6: a PM GO at another head refuses' "$nopm" "$out"
dpm ".security.merges[0].pm.gos = [{pr: 41, head: \"$HP\", comment: \"comment 4201\"}]"
check 'rule 6: a PM GO naming another PR refuses' "$nopm" "$out"
dpm ".security.merges[0].pm.gos = [{pr: 42, head: \"$HW\"}, {pr: 42, head: \"$HP\", comment: \"comment 4202\"}]"
check 'rule 6: a later GO at the merged head counts beside an older one' SHIP "$out"
dpm '.security.merges[0].pm.cases = []'
check 'rule 6: no case is no PM text' SHIP "$out"
dpm '.security.merges[0].backmerge = true'
check 'rule 6: the back-merge needs none' SHIP "$out"
dpm ".security.merges += [{sha: \"$W\", pr: 41, head: \"$HW\", backmerge: false, gates: \"pass\", verdict: \"pass\",
  review: \"none\", reviewWhy: \"\", conditions: false, checked: null, checkedWhy: \"\",
  pm: {cases: [\"roadmap-demo-claims\", \"capability-id-tier\"], paths: [], gos: []}}]"
check 'rule 6: the oldest merge is named first, with the rest after it' \
  "REFUSE no PM GO for #41 at its merged head $HW (PM text: roadmap-demo-claims, capability-id-tier), merged as $W; nor for #42; the PM posts \`dorkos-pm-go v1 repo=made-up/repo pr=41 head=$HW\` on #41 with its provenance line, or the cut takes a P before ${W:0:12}" "$out"
dpm '.security.qaGo = null'
check 'rule 6 is checked before the QA GO, so rule 5 stays last' "$nopm" "$out"
dpm '.security.merges[0].verdict = "none"'
check 'rule 6 comes after Security' \
  "REFUSE Security has not reviewed #42 at the merged head (no passing security-verdict and no verified signed review); a Security RELEASE-OK for v0.150.0 at P $p12 overrides" "$out"
okpm=".security.releaseOk = {issue: 7, comment: \"comment 70\", version: \"0.150.0\", p: \$p} | .security.merges = null"
dpm "$okpm | .security.pmMerges = [{sha: \$p, pr: 42, head: \"$HP\", backmerge: false, pm: $pmtext}]"
check 'rule 6: a RELEASE-OK never stands in for the PM GO' "$nopm" "$out"
dpm "$okpm | .security.pmMerges = [{sha: \$p, pr: 42, head: \"$HP\", backmerge: false, pm: ($pmtext | .gos = [{pr: 42, head: \"$HP\", comment: \"c\"}])}]"
check '... and with the PM GO it ships' SHIP "$out"
dpm "$okpm | .security.pmMerges = [{sha: \$p, pr: 42, head: \"$HP\", backmerge: false, pm: null}]"
check '... and with no PM text it ships, as before' SHIP "$out"
dpm ".security.merges[0].pm = null | .security.tip = \$t | .security.picks = [{pick: \"$K\", source: \"$M\", trailer: \"one\", sha: \"$M\", pr: 47,
  head: \"$HM\", backmerge: false, gates: \"pass\", verdict: \"pass\", review: \"none\", conditions: false, pm: $pmtext}]"
check 'rule 6: a pick of PM text with no PM GO refuses, with no squash to cut below' \
  "REFUSE no PM GO for #47 (picked as ${K:0:12}) at its merged head $HM (PM text: privacy-telemetry); the PM posts \`dorkos-pm-go v1 repo=made-up/repo pr=47 head=$HM\` on #47 with its provenance line" "$out"

# --- 6. the PM GO, through facts ---
pm_go_text() { echo "dorkos-pm-go v1 repo=${3:-made-up/repo} pr=$1 head=$2"; }
pm_files() { # <squash> <path> [<patch>]: that squash's one changed file.
  jq -nc --arg f "$2" --arg p "${3:-@@ -1 +1 @@
-old
+new}" '{files: [{filename: $f, patch: $p}]}' >"$fx/files-$1"
}
sec_reset
pm_files "$P" 'apps/site/src/app/(public)/privacy/page.tsx'
: >"$GH_LOG"
sec
check 'facts: PM text with no GO refuses' "$nopm" "$out"
check '... the facts name the case and the path' '["privacy-telemetry"] ["apps/site/src/app/(public)/privacy/page.tsx"]' \
  "$(jq -c '.security.merges[0].pm | .cases, .paths' "$tmp/facts.json" | paste -sd' ' -)"
check "... it reads main's list and rule at the head it compared" "yes yes" \
  "$(grep -qF "contents/ci/pm-go-paths.json?ref=$H" "$GH_LOG" && echo yes || echo no) $(grep -qF "contents/scripts/ci/pm-go-paths.jq?ref=$H" "$GH_LOG" && echo yes || echo no)"
check "... it reads every page of the squash's files" yes "$(grep -qF -- "--paginate repos/made-up/repo/commits/$P?per_page=100" "$GH_LOG" && echo yes || echo no)"
check '... a merge with no PM text has none' null "$(jq -c '.security.merges[1].pm' "$tmp/facts.json")"
comments_on_by 42 MEMBER "$(pm_go_text 42 "$HP")
$(prov "$PM")"
sec
check 'facts: a PM GO at the merged head, with its provenance, ships' SHIP "$out"
check '... the facts carry it' "[{\"pr\":42,\"head\":\"$HP\",\"comment\":\"comment 4201\"}]" "$(jq -c '.security.merges[0].pm.gos' "$tmp/facts.json")"
comments_on_by 42 MEMBER "  $(pm_go_text 42 "$HP")
$(prov "$PM" flow:provenance)"
sec
check 'facts: surrounding whitespace and the legacy provenance name count' SHIP "$out"
comments_on_by 42 MEMBER "$(pm_go_text 42 "$HW")
$(prov "$PM")"
sec
check 'facts: a PM GO at another head refuses' "$nopm" "$out"
comments_on_by 42 MEMBER "$(pm_go_text 42 "${HP:0:12}")
$(prov "$PM")"
sec
check 'facts: a short head is no GO' "$nopm" "$out"
comments_on_by 42 MEMBER "$(pm_go_text 41 "$HP")
$(prov "$PM")"
sec
check 'facts: a PM GO naming another PR refuses' "$nopm" "$out"
comments_on_by 42 MEMBER "$(pm_go_text 42 "$HP" other/repo)
$(prov "$PM")"
sec
check 'facts: a PM GO for another repository refuses' "$nopm" "$out"
comments_on_by 42 MEMBER "$(pm_go_text 42 "$HP")
$(prov "$QA")"
sec
check "facts: a PM GO with QA's provenance (another agent) refuses" "$nopm" "$out"
comments_on_by 42 MEMBER "$(pm_go_text 42 "$HP")"
sec
check 'facts: a PM GO with no provenance line refuses' "$nopm" "$out"
comments_on_by 42 MEMBER "$(pm_go_text 42 "$HP") $(prov "$PM")"
sec
check 'facts: the provenance must be a line of its own' "$nopm" "$out"
comments_on_by 42 NONE "$(pm_go_text 42 "$HP")
$(prov "$PM")"
sec
check 'facts: a PM GO from outside the repository (author association NONE) refuses' "$nopm" "$out"
comments_on_by 42 CONTRIBUTOR "$(pm_go_text 42 "$HP")
$(prov "$PM")"
sec
check 'facts: CONTRIBUTOR is not a member' "$nopm" "$out"
comments_on_by 42 MEMBER "quoting it: $(pm_go_text 42 "$HP")
$(prov "$PM")"
sec
check 'facts: the GO must be the whole line' "$nopm" "$out"
rm -f "$fx/comments-42"
sec
check 'facts: unreadable PR comments refuse, naming the PR' 'REFUSE unreadable: PM GO: #42 comments' "$out"
echo '[]' >"$fx/comments-42"
# The capability case reads the patch, and an instruction file beside it lifts it.
pm_files "$P" apps/server/src/services/mesh/doors/agent-doors.ts "@@ -1 +1 @@
-  tier: 'observe',
+  tier: 'act',"
sec
check 'facts: a capability tier change with no instruction file refuses' \
  "REFUSE no PM GO for #42 at its merged head $HP (PM text: capability-id-tier), merged as $P; the PM posts \`dorkos-pm-go v1 repo=made-up/repo pr=42 head=$HP\` on #42 with its provenance line, or the cut takes a P before $p12" "$out"
jq -c '.files += [{filename: ".claude/skills/mesh/SKILL.md", patch: "@@ -1 +1 @@\n-a\n+b"}]' "$fx/files-$P" >"$fx/files-$P.new" && mv "$fx/files-$P.new" "$fx/files-$P"
sec
check '... with an instruction file changed beside it, it ships' SHIP "$out"
pm_files "$P" README.md
: >"$GH_LOG"
sec
check 'facts: no listed path: unaffected' SHIP "$out"
check '... and no PR comments are read for it' no "$(grep -qF 'issues/42/comments' "$GH_LOG" && echo yes || echo no)"
rm "$fx/files-$P"
mv "$fx/pm-list" "$fx/pm-list.ok"
sec
check "facts: main's PM list unreadable refuses" 'REFUSE unreadable: PM GO: main path list' "$out"
echo '{"content":"e30K"}' >"$fx/pm-list"
sec
check "facts: main's PM list with no case refuses" 'REFUSE unreadable: PM GO: main path list' "$out"
mv "$fx/pm-list.ok" "$fx/pm-list"
mv "$fx/pm-module" "$fx/pm-module.ok"
echo '{"content":"bm90IGpxCg=="}' >"$fx/pm-module"
sec
check "facts: main's PM rule that does not load refuses" 'REFUSE unreadable: PM GO: main path list' "$out"
mv "$fx/pm-module.ok" "$fx/pm-module"
# A RELEASE-OK covers rule 4, never rule 6: the range is read for it alone.
pm_files "$W" docs/self-hosting/telemetry.mdx
echo '[{"number":5}]' >"$fx/release-ok-issues"
comments_on 5 "$(marker dorkos-security-release-ok "$(ok_text 0.150.0 "$P")")"
qa_go MEMBER "$(go_text 0.150.0 "$P")"
cp "$fx/comments-3" "$fx/comments-5.qa"
jq -s 'add' "$fx/comments-5" "$fx/comments-5.qa" >"$fx/comments-5.both" && mv "$fx/comments-5.both" "$fx/comments-5"
: >"$GH_LOG"
sec
check 'facts: under a RELEASE-OK, PM text in the range still refuses' \
  "REFUSE no PM GO for #41 at its merged head $HW (PM text: privacy-telemetry), merged as $W; the PM posts \`dorkos-pm-go v1 repo=made-up/repo pr=41 head=$HW\` on #41 with its provenance line, or the cut takes a P before ${W:0:12}" "$out"
check '... read for rule 6 alone: no statuses' no "$(grep -qF '/statuses' "$GH_LOG" && echo yes || echo no)"
comments_on_by 41 OWNER "$(pm_go_text 41 "$HW")
$(prov "$PM")"
sec
check '... and with the PM GO it ships' SHIP "$out"
rm -f "$fx/files-$W" "$fx/comments-5.qa"
sec_reset
sec
check 'rule 6 fixtures restored: ship' SHIP "$out"

# --- usage ---
"$SCRIPT" >/dev/null 2>&1
check 'no arguments is a usage error' 2 "$?"
"$SCRIPT" facts 1.2 "$P" >/dev/null 2>&1
check 'a bad version is a usage error' 2 "$?"
"$SCRIPT" facts 0.150.0 abc >/dev/null 2>&1
check 'a short P is a usage error' 2 "$?"
"$SCRIPT" facts 0.150.0 >/dev/null 2>&1
check 'a missing P is a usage error' 2 "$?"
"$SCRIPT" facts 0.150.0 "$P" abc >/dev/null 2>&1
check 'a short tip is a usage error' 2 "$?"
"$SCRIPT" facts 0.150.0 "$P" "$T" extra >/dev/null 2>&1
check 'a fifth argument is a usage error' 2 "$?"
"$SCRIPT" decide >/dev/null 2>&1
check 'decide with no file is a usage error' 2 "$?"
"$SCRIPT" ship 0.150.0 "$P" >/dev/null 2>&1
check 'an unknown command is a usage error' 2 "$?"

echo "release-gate fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
