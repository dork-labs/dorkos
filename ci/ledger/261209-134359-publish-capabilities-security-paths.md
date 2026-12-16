---
id: 261209-134359
title: The security gate watches the DorkOS Publish page capabilities' paths
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

PS5 of DorkOS Publish (DOR-4841) adds the page capabilities that call DorkOS Publish with the account's key: `apps/server/src/services/publishing/`, plus `packages/shared/src/dork-ref.ts` and `packages/shared/src/publishing-schemas.ts`. Spec §17 asks that each path deciding trust join the security path pattern in the same PR. Nothing measurable should move: three more paths match, and PRs touching them get the deep review. Revert only if the paths move or the capabilities are removed.
