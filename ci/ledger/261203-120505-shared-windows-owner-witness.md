---
id: 261203-120505
title: Keep the Windows witness reachable from the shared owner protocol
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.check-windows-custody-witness.x64-producer
  - wf.check-windows-custody-witness.native-arm64
  - wf.check-windows-custody-witness.stock-vitest
prs: []
ratchet-release: []
field-changes: []
---

The Windows ownership protocol moves into the shared package so the runtime
and the test harness can use one implementation. Include the new source
directory and its package export in the existing labeled workflow's paths.
A reviewed same-repository draft that changes only the shared protocol can
then request the same native witness as a change to its test-side imports.

Success means the exact reviewed draft starts the requested Windows jobs and
returns the ordinary evidence. The witness remains opt-in.
