---
id: 261224-134903
title: Security's path list covers send-policy schemas
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-5314 adds `packages/shared/src/send-policy-schemas.ts`, the shared contract for the
person-only send-policy doors. The security path pattern, its Swift copy and the parity
suite now cover that file, with a near-miss row proving the match stays path-scoped.

Hypothesis: only which PRs need Security's sign-off changes, by PRs touching this schema;
no job, trigger, timing or required check moves, so no metric should. Revert the new line
and parity row if the schema moves or the send-policy contract is removed.
