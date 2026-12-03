---
id: 261202-230607
title: Cover the runtime prompts that name Relay delivery tools
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-5644 (C12g) makes Codex, OpenCode, and Doe name the delivery tools their
turn can call. Seven exact runtime paths now join the Security review pattern.
The shared listing helper and loopback rollout already match existing paths.
The workflow, reference fixture, and Swift policy carry the same pattern.

Hypothesis. Only which changes require Security review moves. The jobs,
required checks, and timing settings stay fixed. The path-boundary tests cover
each exact path and a similarly named file outside the rule. Revert the entries
if a change to one of these paths triggers a different gate.
