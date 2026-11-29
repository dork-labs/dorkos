---
id: 261128-224500
title: Security's main path list names the startup file that wires the member directory (member-checks G4)
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

Member-checks G4 (DOR-5334) moves the rooms' two copies of "who is this caller"
into the private-space member directory, which the rooms reach through a port
with one slot. `startup/member-directory.ts` makes that directory, hands it its
two owner reads (`readOwnerAccount` and `ownerAccountExists`) and puts it in the
slot before the rooms; unwired, every room caller is refused and boot stops. The
file decides who counts as the owner, so it joins the main list in
`security-gate.yml`'s `SECURITY_PATH_PATTERN`, its regex fixture and
`Policy.swift`, with a parity row and a look-alike that stays off. Revert only
with the member directory itself.
