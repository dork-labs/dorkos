---
id: 261223-154255
title: release-postpub reads a verdict marker only from a run of this repository's own code
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

`artifact_newest` looked a marker up by its name alone. It now also requires the artifact's
`workflow_run.head_repository_id` to equal its `repository_id`, so only a run of this repository's
own code can stand a release down or have its stored verdict posted again. Runs on a tag, a branch
or main all still count, so nothing changes for the workflow's own markers.

Pinned in `scripts/test-release-postpub.sh` (201 pass): a PASS and a FAIL marker from another head
repository are neither counted nor downloaded, and neither is an artifact whose run is not named.

Revert if the next release's own marker is not found (the record job would post nothing for it).
