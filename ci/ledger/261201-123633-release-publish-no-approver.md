---
id: 261201-123633
title: Release Publish checks no person's approval; publish needs prove, gate and smoke
kind: experiment
status: proposed
actor: agent
gates: [wf.release-publish.publish]
prs: []
hypothesis:
  metric: tracked.merged-to-released
  baseline: 14.2
  baseline_source: 'Ledger 261124-132333: the 7 releases v0.136.0 to v0.141.0 (Nov 18-23), 255 main merges, p50 14.2 h from merge to the npm publish of the first release containing it. Each of those publishes waited for a person to approve npm-release.'
  target: 12
  after_days: 30
ratchet-release: []
field-changes: []
---

Security's condition R3 for taking the daily release live (DOR-5574), design §5. The `publish` job of
`release-publish.yml` no longer checks a person's approval: the step "Require the approver's own
approval, and the tip unchanged" is now "Require the tip unchanged" and runs `publish-gate.ts tip`
only; `publish-gate.ts` loses its `approval` mode and `assertPublishApproval`, with their tests; the
`RELEASE_APPROVER` and `RELEASE_APPROVER_ID` env and their format checks are gone. Unchanged: `publish`
needs `prepare`, `gate` and `smoke` (and so `prove`); it runs in `environment: npm-release`, which npm
trusted publishing is pinned to; hotfix mode is refused in `prove` and again in `gate`.
`scripts/__tests__/release-publish-gate.test.ts` now pins the environment, the missing approval check,
the tip check before `npm publish`, and both hotfix refusals.

Order (go-live doc step 0): this merges only once the organization ruleset that runs required
workflows from main is Active and Security has recorded its test, and right before Dorian removes the
`npm-release` reviewer, so the in-job check never goes before what replaces it.

Revert if a publish reaches npm without `gate` and `smoke` passing in its run.
