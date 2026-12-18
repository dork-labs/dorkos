---
id: 261203-073134
title: Check the installed OpenCode version on selected Windows drafts
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.check-windows-custody-witness.stock-vitest
prs: []
ratchet-release: []
field-changes: []
---

DOR-5259 checks that the selected managed OpenCode executable runs and
reports its pinned version on x64 and ARM64. Require a matching launch
receipt and successful cleanup in the existing opt-in installer check.
The version command gives no evidence about sidecar shutdown.

Compare both receipts at the reviewed commit. Revert this phase if it runs
on ordinary drafts or prevents the stock Vitest proof from reporting.
