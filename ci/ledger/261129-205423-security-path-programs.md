---
id: 261129-205423
title: Security's main path list gains the programs' shapes and composition root (D1 part 2)
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

D1's second part (DOR-5313) adds the owner's programs: their wire shapes, with
the key shown once, in `packages/shared/src/program-schemas.ts`, and their
composition root, which hands the domain the owner reader and the audit
recorder, in `apps/server/src/startup/programs.ts`. Both are Security's to
read, so each joins `security-gate.yml`'s `SECURITY_PATH_PATTERN`, its regex
fixture and `Policy.swift` on its own line, with a row in the gate's path-list
test. The programs' store and capabilities already sit under
`services/core/auth/`. Nothing measurable should move. Revert only with the
files.
