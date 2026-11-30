---
id: 261129-022245
title: Security's main path list names the folder that wires every converted tool group's reach (C9b-2)
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

C9b (DOR-5483) turns the remaining hand-registered DorkOS tools into
capabilities, group by group. Each group reaches what it needs in other domains
through a field of `AgentToolDeps` that boot fills, and unwired, the tools that
need it refuse. Those boot files live in one folder,
`apps/server/src/startup/agent-tool-reach/` (architect A5, Security S4), which
joins the main list in `security-gate.yml`'s `SECURITY_PATH_PATTERN`, its regex
fixture and `Policy.swift` in the PR that creates it (C9b-2, the core tools'
`core-tool-reach.ts`), with a parity row and a look-alike that stays off.
C9a's `startup/task-tool-reach.ts` keeps its own line until it moves into the
folder. Revert only with the conversion itself.
