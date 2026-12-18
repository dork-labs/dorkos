---
id: 261202-201524
title: Verify the prepared inbox addon on Windows runners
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

DOR-4500 runs the existing opt-in x64, ia32 and native ARM64 inbox fixture
through the prepared-addon loader in both fixture processes. The current
build produces the addon once per architecture. The evidence retains a
verified source manifest beside the prepared addon, and the success receipt
must report that manifest's digest and confirm the metadata record lifecycle.

The guarded process witness, runner matrix and required checks are unchanged.
Revert the driver change if an eligible runner cannot produce the receipt for
the same source-built addon. The separate portable broker tests cover record
coordination with an injected binding.
