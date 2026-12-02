---
id: 261201-234005
title: A manual release is a dispatch of the daily release, with checked version, p and confirm inputs
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.daily-release.plan
  - wf.daily-release.cut
  - wf.daily-release.slot-done
  - wf.release-publish.record
prs: []
ratchet-release: []
field-changes: []
---

DOR-5123, plan-one-release-path Decisions: Dorian wants the manual release to be the daily release,
started by hand (Q2: it takes the day's slot). Security's Q7 conditions (t2d, Dec 1), and its
in-flight condition the same day.

**Baseline.** A manual release needs the hand flow (`/system:release`) with a freeze. A dispatch of
`daily-release.yml` could not name a version or a commit, and `release-commit.ts --commit` refused
`--version`. A dispatched cut wrote no slot marker, so the 15:07Z cron could cut again that day.

**Change.**

- `workflow_dispatch` takes `version`, `p` and `confirm` for `action=cut`
  (`scripts/release/daily-release-inputs.sh`). Before any read, `inputs` checks their shapes:
  version X.Y.Z with no leading zero, p 40 lowercase hex, confirm true or false. It refuses all
  three with `action=advance` or `rollback`. A rehearsal may carry them, because it plans the same
  cut and writes nothing. After `decide`, `inputs-cut` takes version or p only on exactly `CUT`, so a
  RESUME, a ROLLBACK or a release in flight refuses them. version must be strictly above npm's latest
  and the highest vX.Y.Z tag, read with G3's `npm_and_tags`, and a new major needs `confirm=true`.
  `inputs-pin` replaces the pick with p only when `release-gate.sh` answers SHIP.
- `release-commit.ts --commit` takes `--version`. The target must still be
  `release-commit/v<version>`, and the version must still be above `--previous` and the migration
  floor. The cut passes it only when it is the planned version, never on a resumed cut.
- The cut writes a record (actor through `env:`, the event, the inputs) before its first write, and
  uploads it as `daily-release-cut-vX.Y.Z`. `release-record.sh` reads the newest one from a run of
  main's `daily-release.yml` into the R4 issue: a dispatcher and inputs, or "none" for a schedule or
  backstop cut. The record job gains `actions: read`.
- `slot-done` also runs for a dispatched cut that cut, naming the plan's day. `timed-slot.sh` counts
  a dispatch run's marker on main, and leaves failed dispatches out of `MAX_FAILED`, so refused
  inputs cannot use up the day's cron.
- The plan job's output logic moved into `daily-release-summary.sh step_outputs`, so the workflow
  does not grow.

**Target.** A manual release is a dispatch with checked inputs and 0 freezes. Rows in
`scripts/test-daily-release-inputs.sh`, `-cut.sh`, `test-release-record.sh` and
`test-timed-slot.sh` cover:

- each malformed input;
- version equal to npm latest, below the tag, and above both;
- a major with and without confirm;
- p shipped and refused;
- inputs with advance and rollback;
- version or p while a RESUME or a rollback is pending;
- the record for a dispatch, a schedule and a backstop;
- the marker for a dispatched cut, a refused dispatch and a no-op.

Each rule was broken by hand and a row failed. Evaluate after the first live manual release.

Revert if a dispatch cuts a version not above npm latest and the tag, cuts a P the gate did not
ship, applies a dispatched version or p to a resumed cut, or a refused dispatch writes the marker.
