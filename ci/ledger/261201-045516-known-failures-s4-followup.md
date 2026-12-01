---
id: 261201-045516
title: The known-failures list needs every shard's report from main's run; Security's follow-up rows
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

Security's follow-ups on #4853 (DOR-5579, entry 261201-031027):

- S4: the list is empty unless main's run has one report artifact per shard job and per extra report job,
  with no other report artifacts;
- a head_branch row;
- a parity row on a file outside the Security path list;
- a runCensus row, with the --known scan extended to scripts/;
- the ALLGREEN reliance for entries queued ahead, documented in the known-failures.ts header and in 261201-031027.

S4 only makes the list empty more often, so nothing measurable should move. Revert if the list is never
built because main's artifacts never pass S4.
