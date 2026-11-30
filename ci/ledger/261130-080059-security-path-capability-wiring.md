---
id: 261130-080059
title: Security's main path list gains the capabilities step's wiring folder
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

The capabilities startup step split its MCP-server-management wiring into
`apps/server/src/startup/steps/capability-wiring/` (#4736). That wiring was
Security's to read inside `startup/steps/capabilities.ts`, so the folder joins
`security-gate.yml`'s `SECURITY_PATH_PATTERN`, its regex fixture and
`Policy.swift` on its own line, beside the capabilities step, with a parity row
whose look-alike sits outside the folder. Nothing measurable should move.
Revert only with the files.
