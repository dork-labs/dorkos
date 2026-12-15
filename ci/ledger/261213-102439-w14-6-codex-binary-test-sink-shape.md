---
id: 261213-102439
title: "W14-6 - the Codex binary test follows the Activity sink's new shape"
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

W14-6 (DOR-5292) threads the chat through Codex's project-config Activity line, so each entry gains an optional `chatId` and the sink may return `false` when a line could not be written. The real-Codex binary test (`app-server.binary.test.ts`, DOR-4408 case) follows that shape: its sink returns nothing (`void lines.push(entry)`) and it matches the line with `toMatchObject` instead of `toEqual`, so the new field doesn't fail it. What it asserts is unchanged: the repo's MCP server starts only at Full, and the Activity line says so.

Nothing measurable should move. Revert if that case starts passing a line it should have refused.
