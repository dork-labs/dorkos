---
id: 261223-210530
title: The release gate cuts below a merged PR that changed PM-owned text with no PM GO
kind: experiment
status: proposed
actor: agent
gates:
  - wf.daily-release.plan
  - wf.release-publish.gate
prs: []
hypothesis:
  metric: tracked.pm-text-released-without-go
  baseline: 47
  baseline_source: 'main first-parent history for the 7 days to c8ba98d26f (Dec 19-26 2026, 328 merges, 9 of them back-merges), each run through scripts/ci/pm-go-paths.jq on its files and patches from git, and each match read on GitHub for a PM GO at its merged head: 50 touch a PM case, 3 carry the GO and 47 do not. Those 47 shipped, or were set to ship, since no gate read a GO.'
  target: 0
  after_days: 14
ratchet-release: []
field-changes: []
---

DOR-5741 (PM ruling, Dec 23), the backstop half. Entry 261223-200627 labels the PRs; this one
makes the release refuse to ship one with no PM GO.

- `scripts/release-gate.sh` gains rule 6, checked after Security's rule 4 and before QA's GO, so
  QA's GO stays last and the cut's "only QA's GO is missing" rule still holds. For each merge in
  the range and each pick's source, it reads the squash's files and patches (`commits/<sha>`) and
  runs main's `scripts/ci/pm-go-paths.jq` against main's `ci/pm-go-paths.json`, both read through
  the contents API at the head it compared. A PR that touches a case needs a comment with the
  exact line `dorkos-pm-go v1 repo=<owner/name> pr=<n> head=<merged head>`, from OWNER, MEMBER or
  COLLABORATOR, carrying the PM agent's provenance line. Another head, PR, repository or agent is
  no GO. A RELEASE-OK never stands in: under one, the range is still read for this rule alone (PR,
  files, and comments only when a case applies; no statuses). The refusal names the oldest such
  PR, its merged head and its squash.
- `scripts/daily-release.sh pick` reads that squash from the refusal and passes over every
  candidate that holds it (GitHub's compare) without asking the gate. Neither those nor the ask
  that found the PR count against `MAX_CANDIDATES`, so the cut takes the newest P below the PR. A
  compare that fails asks the gate, which decides. A pick's refusal names no squash: it waits, as
  any other tag-time refusal does. `pin` (a dispatch's `p`, a rollback, a resume) refuses with the
  reason and never steps back.
- The step back stops at the last back-merge. Below it main reads an older `VERSION`, which
  `release-commit.ts` refuses, so `pick` answers `NONE` and names the PR. A live read-only run on
  Dec 26 found this: with #6316 merged between v0.164.0's cut and its back-merge, the step back
  landed on 614d08bc, the commit v0.164.0 itself shipped from. Such a PR holds the next release
  until the PM's GO.
- A range with no listed-path PR decides exactly as before. Under a RELEASE-OK the range is now
  read (the previous tag and the compare), so a failed read there refuses where it did not.

Pinned in `scripts/test-release-gate.sh` (381 to 427 checks), `scripts/test-daily-release.sh` (557
to 568) and `scripts/test-daily-release-inputs.sh` (162 to 164), counted on main at c8ba98d26f. One
existing check changed on purpose: under a RELEASE-OK the range is read, for rule 6 alone. Against
main's gate and daily-release code, 30 release-gate checks and 5 daily-release checks fail.

The metric that can get worse is `tracked.merged-to-released` (17 h, entry 261223-150300): about
one merge in six touches a PM case, and each one with no GO holds back everything merged after
it. Revert, or narrow the list with the PM, if `merged-to-released` p50 doubles over two weeks, if
a missing GO holds a whole release for more than a day twice in two weeks, or if a cut ever stalls
on a GO the PM had posted.
