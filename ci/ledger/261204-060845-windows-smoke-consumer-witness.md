---
id: 261204-060845
title: Verify standalone smoke completion on prepared Windows runners
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.check-windows-custody-witness.x64-producer
  - wf.check-windows-custody-witness.native-arm64
prs: []
ratchet-release: []
field-changes: []
---

DOR-4500 adds a standalone smoke test to the existing opt-in Windows witness.
A small local fixture exercises the smoke report against each runner's prepared
process owner. Its receipt must record one passing test, distinct stdout and
stderr, exit status 23 and confirmed cleanup. The fixture also checks that a
mismatched build digest starts nothing.

The ordinary smoke launcher and required checks stay as they are. Revert this
registration if an eligible Windows runner cannot produce the smoke receipt.
