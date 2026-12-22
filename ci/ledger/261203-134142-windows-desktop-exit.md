---
id: 261203-134142
title: Observe packaged Windows Desktop parent exit separately from build verification
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.check-windows-custody-witness.desktop-x64
prs: []
ratchet-release: []
field-changes: []
---

DOR-5259 requires a Windows x64 lifetime observation through the shipped
Desktop entry. A new same-repository draft label, `run:windows-desktop-exit`,
reuses the unsigned build. Review the exact head before applying the label.
The existing `run:windows-desktop-owner` check still stops after inspection.
Required checks and the job's time limit are unchanged.

The disposable hosted runner must have no earlier app or runtime profile
and the package must have no updater feed. The app receives a minimal
environment, local backend endpoints and a synthetic managed catalog.
A connection to the local backend fails the check. These settings constrain
known startup paths and provide no general network isolation.

Only a fresh menu response and an independent observation of the exact
process chain can pass. The report records exit after the Desktop parent
stops while a separate copy stays alive. This measures which processes
exited and cannot establish the sole cause. It covers an unsigned directory
and a synthetic runtime. Signed installers and the CLI need separate proof.
Revert if the label runs on another head or an ambiguous process can pass.
