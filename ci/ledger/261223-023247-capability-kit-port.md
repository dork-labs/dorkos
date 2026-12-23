---
id: 261223-023247
title: The import rule names the computer tools kit as a port (C15)
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

Step C15 of `specs/computer-side-starts-alone` moves the computer tools kit's definition types into a kernel module, `services/core/capability-kit/` (§5.9). Its barrel, `core/capability-kit/capability-kit.ts`, holds `defineKitTool`, the kit runner port, the in-process runner and the kit's own result classes (`KitToolError`, `KitImageResult`). Kit tool files in computer-side domains (`session/agent-compaction` first) declare through it, so it is a port, as `core/agent-tool-kit` became one in C9a. It imports only `@dorkos/shared` and files of its own folder. It joins `PORTS` in `apps/server/eslint-rules/import-boundary.js`, for the architect to read.

Hypothesis: only which imports the rule counts changes, by those of this one file. No job, trigger, timing or required check moves, so no metric should. Revert, by removing the entry and moving the kit tools back onto `defineCapability`, if the kit ever needs to import a domain.
