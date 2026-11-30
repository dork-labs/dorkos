---
id: 261130-125821
title: The security-review bot comment and status say pr-gates decides, not a label
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

On every security-path PR, `security-gate.mjs` comments "Security gate: `security-review = pending`"
followed by "sensitive approvals require a security-reviewed label newer than the last push", and
the `security-review` status reads "Security approval required for this SHA". Neither is a
required check: `pr-gates` decides, and it passes on the cloud Security lens or Security's signed
review (DOR-5119; #4767 passed on the lens alone). Agents read the text as a reason to wait for, or
hold a PR on, the local Security agent's label, which goes against AGENTS principles 1 and 8
(Dorian, Nov 30).

The comment now opens with "Not a merge requirement: `pr-gates` decides…" and keeps the label rule
below it, for the record. The status says "Not required: pr-gates decides (cloud lens or signed
review)". `contributing/ci.md` drops "so `pr-gates` stays red". No logic, state or required check
changes: hygiene.

Baseline: Nov 30, sessions t8, t15, t19, t2b and t13 kept steps such as "ask t2d to sign" or "hold
until Security signs" in their briefs, handoffs or memory.
Target: no new PR held, or left waiting, for a local Security sign that the cloud lens already
passed.
Evaluate: Dec 7, over the week's PRs with `hold` comments and t2d's signs.

Revert if Security finds the new wording hides a state it needs to see. Reword it then; don't go
back to the old text.
