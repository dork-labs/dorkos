---
id: 261219-225240
title: The label-era Security gate is retired; pr-gates is Security's only check
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.pr-gates.pr-gates
prs: []
ratchet-release: []
field-changes: []
---

CI pipeline map, item 4, step C (agreed with Security on Dec 16). `pr-gates` has been the required
Security check on `main` since Nov 23, and since Dec 18 on `release/*` too (the release-branch
ruleset requires `release-branch-contents` and `pr-gates`; release PR #5891 passed `pr-gates` on
the cloud Security verdict). The label-era gate that posted the advisory `security-review` status
was no longer required anywhere, so it goes:

- workflows `security-gate.yml`, `security-review-initialize.yml` and `security-review-request.yml`;
- `.github/scripts/security-verdict.mjs`, `security-verdict-target.mjs`, `security-required-checks.mjs`
  and `security-gate-rerun.jq`, with their tests;
- `ci/security-gate-promotion.md` and `ci/security-gate-org-ruleset.proposed.json` (the verdict App's
  section moves to `ci/security-verdict-app.md`).

What stays: `.github/scripts/security-gate.mjs` is now only Security's path lists (read from
`.github/scripts/fixtures/`), their matcher, `workflowFiles`/`judgeFiles` (moved in for the daily
sweep's P0 mark), and the read-only helpers the design-token guard uses. `security-label-at-head.mjs`
keeps only the generic "label newer than the head" rule the guard uses. The cloud lens
(`security-verdict.yml`, `scripts/security-verdict-check.sh`) is untouched.

Callers moved off the old names: `should-arm-automerge.sh` requires a passing `pr-gates` row by
name (was `security-gate` and `security-review`); `gate-start-alarm.sh` watches `pr-gates`,
`not-held` and `release-window`; `test.yml` and `browser-test.yml` no longer archive the deleted
workflow; `daily-sweep.yml` checks out only the module and its two lists; `ci/gates.yaml`,
`ci/config.yaml` drop the retired entries (`tracked.security-review-verdict-rate` stays in
`ci/metrics.yaml`, marked retired, so the entry that named it still points at a catalogue id); docs
and skills point at the path-list file. Older ledger entries about the label gate itself are marked
`reverted`; entries whose change lives on (mostly Security path-list additions) keep their status and
only drop the retired gate ids, each with a one-line note.

Left for a follow-up Security signs, since those files need its signature: stale comments in
`ci/security/signoff.sh`, `ci/security/never-excuse.txt` and `scripts/pr-gates-check.sh` (and
whether its `signoff` mode stays).

Revert if a required check, the re-arm path, the daily sweep or the design-token guard turns red
or stops deciding because a deleted file is missing.
