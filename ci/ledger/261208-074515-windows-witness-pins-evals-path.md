---
id: 261208-074515
title: The Windows custody witness pins its actions by SHA, and an eval-only change selects it
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.check-windows-custody-witness.x64-producer
  - wf.check-windows-custody-witness.eval-x64
prs: []
ratchet-release: []
field-changes: []
---

From Security's sweep of #5349 (Dec 7). `windows-custody-witness.yml` referenced `actions/checkout`,
`upload-artifact` and `download-artifact` by tag in eight places. It now uses the same SHAs as every
other workflow (checkout v7.0.1, upload-artifact v7.0.2, download-artifact v8.0.2). Its `paths:`
filter now also lists `packages/evals/**`: `eval-x64` builds and runs the evals package, so an
eval-only change on a labelled draft PR used to skip it.

Hygiene: the run is opt-in by label and the action versions are the ones already in use, so nothing
measurable should move. Revert by reverting the PR if a pinned action fails where the tag worked.
