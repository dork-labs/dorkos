---
id: 261201-213600
title: Security's main path list gains the five places each runtime is handed the DorkOS tool server
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-5484 (step C10-5). Each runtime is handed the DorkOS tool server, its
bearer and its timeouts in one of five places: OpenCode's MCP folder
(`runtimes/opencode/mcp/`), Doe's (`runtimes/doe/mcp.ts`), the shared
injection (`runtimes/shared/dorkos-mcp-injection.ts`), the connector tools
hand-off (`runtimes/connector-tools.ts`) and the computer's bridge
(`startup/computer-mcp-bridge.ts`). On Security's read of the C10 plan
(t2d, 2026-12-01), each joins `SECURITY_PATH_PATTERN` (workflow, reference
fixture and `Policy.swift`, byte-identical) on its own line, with a parity row
whose look-alike stays off.

Hypothesis: only which PRs need Security's sign-off changes, by the PRs that
touch these five; no job, trigger, timing or required check moves, so no
metric should. Revert, with the lines, if a PR touching only them is ever held
for a reason other than Security's read.
