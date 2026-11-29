---
id: 261129-070852
title: The owner-checks ratchet treats a same-file rename as a move, and exempts the person gate's two files
kind: hygiene
status: proposed
actor: agent
gates: []
prs: [4670]
ratchet-release: []
field-changes: []
---

C6 (DOR-5272) moved the egress broker's owner read behind the person gate port. The read stays one counted site in the same file under a new name, but `--base` refused any entry the base lacked, so a rename looked like an addition. Now an entry the base lacked passes only when its group (section, file, class and, for counted, step) sums no higher than at base; rows pin that growing, adding, or moving across file, class or step is still refused. `EXEMPT` gains the port's file (its unwired default answers nobody) and the one file that wires the owner reader into it, as exact files, on the same footing as `startup/steps/computer-owner.ts`. The counted total is unchanged (77). Revert if a rename is ever used to hide a new owner test: the group sum should make that impossible.
