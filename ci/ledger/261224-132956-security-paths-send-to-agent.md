---
id: 261224-132956
title: Security's path list covers the send resolver, a key's reach and the turn's mark rule
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

Send to an agent (DOR-5155). Security asked, in its reviews of #6181 and the D5 and D13a
pre-reads, for three more entries in `SECURITY_PATH_PATTERN`, the reviewed fixture and
`tools/security-approve/Policy.swift`: `apps/server/src/lib/sends/` (the send resolver, merged in
#6181), `apps/server/src/lib/program-reach/` (a key's reach, coming in D13a) and
`packages/shared/src/turn-(origin|origin-marks|command-intent).ts` (the rule that marks a turn's
words, which matched no entry before). `middleware/program-reach-gate.ts` is already covered by
the `(http|routes|middleware)/` entry. `security-paths-check.test.mjs` gains a match and a
near-miss row for each. Security updates its installed local checker to match. Nothing measurable
should move; revert only if one of these folders moves.
