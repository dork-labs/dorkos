---
id: 261209-115245
title: The security gate watches the DorkOS Publish copy maker's paths
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

PS2 of DorkOS Publish (DOR-5405) adds code that decides which files leave the computer when a page is published: `apps/server/src/services/publishing-copy/`, its startup wiring `apps/server/src/startup/publishing/publishing-copy.ts`, and the `publishing.limits` config block. Spec §17 asks that each path deciding trust join the security path pattern in the same PR. Nothing measurable should move: three more paths match, and PRs touching them get the deep review. Revert only if the paths move or the copy maker is removed.
