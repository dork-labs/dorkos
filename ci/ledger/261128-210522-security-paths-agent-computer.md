---
id: 261128-210522
title: Security's path list covers the agent-computer write allowlist and the capability wiring
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

`services/core/agent-computer/` holds the default-deny list of writes an agent
may make on an agent computer (`agent-writes.ts`), the hub-owned refusals and
the agent gate; a change that adds an agent write there now reaches Security.
`startup/steps/capabilities.ts` wires the caller bars' ports into the
registry (the chat-turn bar's included); a swapped or dropped port changes who
a bar admits. Same entries in the workflow, the fixture and Policy.swift, with
parity rows and look-alikes.
