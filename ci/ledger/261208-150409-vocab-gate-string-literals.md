---
id: 261208-150409
title: The vocab gate reads "Wi-Fi" in string literals and JSON
kind: hygiene
status: proposed
actor: agent
gates: [wf.typecheck.typecheck, wf.scripts-test.harness]
prs: []
ratchet-release: []
field-changes: []
---

The code-prose scope of `check-vocab-gate.ts` read wave 8's "Wi-Fi" only in
comments and test titles, and `code-names.ts` reads only the joined `wifi`. So
about 80 lines that spelled out "Wi-Fi" inside string literals and JSON (test
data, census reasons, a baseline's prose) sat on main after the rename
(DOR-5598).

The scope now reads a spelled-out term (one with punctuation, which no name
can hold) in every string and template literal, module paths and test titles
aside, and in every `.json` file under `apps/*/src` and `packages/*/src`. A
hyphen no longer hides it ("Wi-Fi-held"). The lines are reworded in the same
change; new pin rows fail on the old scope.

Hygiene, not an experiment: no gate timing or failure rate should move. Revert,
or add a scoped allowlist entry, if the scope fires on a genuine Wi-Fi
reference or a technical string it should not judge.
