---
id: 261226-223434
title: The config migration gate waits for unreleased migration keys before a setting can be taken back
kind: hygiene
status: proposed
actor: agent
gates: [wf.typecheck.typecheck, wf.typecheck.policy]
prs: []
ratchet-release: []
field-changes: []
---

Follow-up to 261226-125831, from its after-merge review. That change lets a PR take a setting back to exactly
what the last release has, with no migration and no written reason. It now does so only while the base has no
`CONFIG_MIGRATIONS` key waiting for a release. A waiting key still runs on stored files at the next upgrade, so
the last release's shape alone does not settle what they will hold.

A key is waiting when the newest release does not run it: its version is above that release, or it is not in
that release's own table because it merged after the release was cut. While one waits, a removal or a retype
needs its migration or its reason, as before 261226-125831. The cost is that an auto-revert of a PR that added a
setting is refused in that window.

Pinned by three cases in `scripts/config-migration/__tests__/fixtures/cases.json`. No key was waiting when this
was written. Too rare to set a rate target. Evaluate with 261226-125831, on the next auto-revert of a PR that
changed the config's shape. Revert if it refuses one while no key is waiting.
