---
id: 261130-153352
title: Security's main path list drops mcp-tool-tiers.ts, which C9b-10 deletes
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

C9b-10 (DOR-5483) deletes the hand-registered tools' tier table,
`apps/server/src/services/core/mcp-tool-tiers.ts`, with the hand gate: every
DorkOS tool is a capability now, gated in `registry.invoke`. Its alternative
leaves `security-gate.yml`'s `SECURITY_PATH_PATTERN`, the regex fixture and
`Policy.swift`, so the line names `mcp-server.ts` alone, and the parity row
for the deleted path goes. Coverage of what remains is unchanged; the tiers now
live on each capability, under `services/core/capabilities/` and the domains'
own paths. Revert only with the deletion.
