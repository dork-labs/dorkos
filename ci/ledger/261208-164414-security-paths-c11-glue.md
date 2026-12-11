---
id: 261208-164414
title: Security's path lists follow Claude Code's tools glue out of mcp-tools (C11)
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

C11-2 (DOR-5485) moves everything Claude Code's in-session DorkOS tool server
lists and calls out of `runtimes/claude-code/mcp-tools/` into startup
(`startup/agent-tool-reach/in-session-tools.ts`, already on the main list), and
the `<tasks_tools>` prompt block, whose cross-agent scheduling rule the
`mcp-tools/tasks/` entry covered, to
`runtimes/claude-code/messaging/turn-context/tasks-tools-context.ts`.
`SECURITY_PATH_PATTERN` (the workflow, the regex fixture and `Policy.swift`,
identical) and `SECURITY_DEEP_PATH_PATTERN` name the moved file in place of
`mcp-tools/tasks/`, and drop `mcp-tools/session-start-permission.ts` and
`mcp-tools/session-tools.ts`, which C9b-9 and C11-1 removed. The main list also
gains `mcp-tools/index.ts`, the factory that hands Claude Code its DorkOS tool
server, as C10-5a added each loopback runtime's, with `mcp-tools/session-turn-facts.ts`
(it builds the per-call caller facts) and `mcp-tools/tool-exposure.ts` (it applies
the already-listed exposure policy), at Security's ask. Nothing is narrowed: every
covered file is still covered at its new path. Revert only with the move.
