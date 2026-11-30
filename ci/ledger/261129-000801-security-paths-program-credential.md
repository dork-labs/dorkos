---
id: 261129-000801
title: Security's path list covers the presented-credential rule and the audit schemas
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-5313 (D1, part 1, #4664). Two files that decide who is calling and how
that is recorded become security paths, on Security's call (t2d, 2026-11-28):
`apps/server/src/lib/http/program-credential.ts` (the one rule for what a
request presents) and `packages/shared/src/audit-schemas.ts` (the audit
actor kinds). `SECURITY_PATH_PATTERN` (workflow, reference fixture and
`Policy.swift`) gains both entries. Neither file exists on main yet; #4664
adds them and their parity rows. This lands first and alone so #4664 stops
conflicting on the one pattern line. It only widens which PRs need Security's
review. No job, timing or trigger changes, so nothing measurable should move.
