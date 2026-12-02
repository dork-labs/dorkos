---
id: 261201-232200
title: A Chromium exit 1 without STOP. is its own refusal, and a rollback that stopped after its branch resumes
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.daily-release.plan
  - wf.daily-release.cut
prs: []
ratchet-release: []
field-changes: []
---

Follow-ups to the daily-release go-live fixes (ledger 261201-215200, #4947): Security t2d's S1
and S2, and DOR-5605. All three land before `DAILY_RELEASE_LIVE=on`.

**Baseline.** `plan` read every chromium-age.ts exit 1 as "over the age limit" (plan exit 4),
including a crash or an uncaught throw. A rollback cut that stopped after creating
`release/v<bad+1>` at P_prev had no way forward. The next cut or advance either waited on the
rollback's own release-hold issue or decided `RESUME`, which planned it as an ordinary cut, and
that plan is refused. A re-dispatched rollback was refused because a newer release was in flight.

**Change.**

- **S1.** Exit 1 is plan exit 4 only when the check's output starts with `STOP.`, the over-limit
  verdict chromium-age.ts prints. Any other exit 1 is plan exit 6, with the reason "the Chromium
  age check failed", and the summary has its own line for it. Each refuses the cut.
  chromium-age.test.ts pins the single `STOP.` line.
- **S2.** Security-path parity hit rows for `scripts/release/daily-release-cut.sh` and
  `scripts/release/daily-release-previous.sh`. Both are gated already by `^scripts/(release|publish)`.
- **DOR-5605.** Take a branch waiting to RESUME, `release/vX.Y.Z` with Z > 0. `facts` reads the
  rollback facts for X.Y.(Z-1) (`rollback_for`). The cut or advance decides `ROLLBACK` again when
  three things hold:
  - X.Y.(Z-1) is the newest version on npm.
  - v<prev> is one commit on top of main.
  - Its merge base, P_prev, is the branch's commit.

  That `ROLLBACK` goes through the existing path: `pin` P_prev, a plan with `--rollback`, the hold
  job (a no-op while the hold is open), and a cut that keeps the branch and rewrites the release
  commit and opens the PR. Only `DAILY_RELEASE_HOLD` holds it, because the release-hold issue is
  the rollback's own. Any other branch still RESUMEs under the same rules as before.

**Target.** Rows in `scripts/test-daily-release-cut.sh` cover:

- Chromium exit 1 with `STOP.`, exit 1 without it, exit 1 with `STOP.` after another line, and
  exit 2.
- A rollback that stops after its branch and then resumes, end to end.
- Advance resuming it, `DAILY_RELEASE_HOLD` holding it, and main not yet back-merged.
- No rollback when the branch is not at P_prev, when v<prev> is not one commit ahead, or when the
  version is not the newest on npm.
- Unreadable npm versions, and no rollback read for an X.Y.0 or while the PR is open.

Each new rule was broken by hand and a row failed.

Revert if a cut or advance ever decides `ROLLBACK` for a branch that a rollback cut did not create
at P_prev.
