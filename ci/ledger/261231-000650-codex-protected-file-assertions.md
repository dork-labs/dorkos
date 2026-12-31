---
id: 261231-000650
title: Check each protected file refusal independently
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

The macOS binary test could match one refusal inside a longer marker. Match
each complete line and check that the link is absent. The transport test
also verifies that unlinking the account revokes access to credits.

The existing jobs, permissions and thresholds stay in place. If the binary
changes its output, check the filesystem result before revising the parser.
