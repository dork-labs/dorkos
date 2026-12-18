---
id: 261205-235325
title: Observe Windows eval child shutdown in both checkout layouts
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.check-windows-custody-witness.eval-x64
prs: []
ratchet-release: []
field-changes: []
---

DOR-4500 needs a Windows x64 check of the private eval child launcher before
ordinary runs can use it. Apply `run:windows-eval-custody` only after reviewing
a same-repository draft. One job builds that head and runs an inert loopback
server twice, from source and emitted JavaScript. Each run builds its own
owner from the checkout and must confirm shutdown and selective removal.

The first cold build may miss the existing startup deadline. Keep that failure
visible. The artifact contains only the two completed reports. The job log
retains any earlier completed report and the last observed phase on a fixture
failure. Revert if the job runs unrequested or accepts incomplete shutdown.
The default launcher and required checks stay unchanged.
