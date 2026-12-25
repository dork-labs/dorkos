---
id: 261224-192002
title: codex-sandbox requires each Linux Full row by name
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

Follows 261224-123316. The job's assert step already fails a skipped or failing native test and a suite that ran nothing, and it names the two protected probes. It now also names each row of `full-start-hidden-paths.binary.test.ts`, so a row that is renamed or dropped fails the job instead of passing unseen. Hypothesis: no change in runtime or flake rate; the only new red is a missing row, which is a real finding. Nothing else in the job changes.
