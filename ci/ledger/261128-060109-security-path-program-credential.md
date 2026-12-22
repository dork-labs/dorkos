---
id: 261128-060109
title: The program-credential headers and the audit actor's shape are Security paths
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-5313 makes a key a program in every posture: the session gate now checks any program-credential header on
`/api/*` and on a stream upgrade, whether or not this computer asks for a password. The list of those headers moved to a
leaf module, `apps/server/src/lib/http/program-credential.ts`, that the gate and every person bar read, and the audit
actor gained the `program` kind in `packages/shared/src/audit-schemas.ts`. Neither file was in `SECURITY_PATH_PATTERN`
(`lib/caller-principal.ts` already was), so a change to which headers count as a key, or to how a program is recorded,
could merge without Security's review. The pattern's `lib/(caller-authority|…|http/person-bar)` alternative gains
`http/program-credential`, and the shared-schema alternative gains `audit-schemas`, in `security-gate.yml`, the reviewed
fixture and `tools/security-approve/Policy.swift`, kept equal by the parity test, with three path rows and one negative
row. Security updates its installed local checker to match. Revert only if either file stops deciding or recording who a
caller is.

Retired gate ids dropped 2026-12-19 (ledger 261219-225240): wf.security-gate.security-gate; the label-era workflow is gone, its change lives on in .github/scripts/fixtures/ (the Security path lists).
