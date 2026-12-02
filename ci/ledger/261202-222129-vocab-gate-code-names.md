---
id: 261202-222129
title: The vocab gate refuses a name in code that says "wifi" (code-names scope)
kind: hygiene
status: proposed
actor: agent
gates: [wf.typecheck.typecheck]
prs: []
ratchet-release: []
field-changes: []
---

The network listener's code now says `network`, and its route, ingress and
stored session route say `lan` (DOR-5598). A new code-names scope in
`scripts/check-vocab-gate.ts` (`scripts/vocab-gate/code-names.ts`) keeps it
that way: an identifier, string or template literal, regular expression, JSX
text or file name under an app's or a package's `src` that holds "wifi" fails
the gate. Comments and test titles stay with the code-prose scope. The few
names that keep the word (a stored column, a kept card reason, old audit rows,
the radio icons, the rows that pin the names before) are a short list in that
file, each with its reason; a suite checks each is still used.

Hygiene, not an experiment: on this branch it reports 0 hits, and it adds one
parse of the handful of source files that hold the word, so the `typecheck`
job's time should not move. Revert it, or add a kept name with a reason, if it
fires on a name that has to stay.
