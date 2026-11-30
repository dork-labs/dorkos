---
id: 261130-054636
title: Security's main path list drops binding-tools.ts's own line, now covered by services/relay/ (C9b-8)
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

C9b-8 (DOR-5483) moves `apps/server/src/services/runtimes/claude-code/mcp-tools/binding-tools.ts`
to `apps/server/src/services/relay/agent-tools/binding-tools.ts`, beside the
other relay tools. `services/relay/` is already on the main list, so the
file's own line goes from `security-gate.yml`'s `SECURITY_PATH_PATTERN`, its
regex fixture and `Policy.swift`; the parity row now names the new path, with
the old one as the look-alike that stays off. Coverage is unchanged: the file
stays a Security path, by its folder. Revert only with the move.
