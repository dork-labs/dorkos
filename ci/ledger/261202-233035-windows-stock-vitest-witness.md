---
id: 261202-233035
title: Run stock Vitest custody proof on Windows
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.windows-custody-witness.stock-vitest
prs: []
ratchet-release: []
field-changes: []
---

DOR-4500 needs stock root and direct server Vitest evidence with the
source-built Windows inbox. A separate label on a same-repository draft
runs the existing inbox receipt first on each Windows Node architecture,
then requires all six stock runner observations on the same commit and addon.
Partial receipts and bounded runner logs remain available when a case fails.

The optional job uses the existing workflow path filter. The guarded process
jobs and required checks do not change. Remove the optional job if it starts
on unrequested runs or cannot produce attributable observations on eligible
runners. The watch proof remains separate.
