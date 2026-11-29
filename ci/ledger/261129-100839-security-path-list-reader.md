---
id: 261129-100839
title: the security gate reads its path list as one entry per line or as the old single line
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

Step 1 of 2 for #4698 (the security path list goes one entry per line in its
three homes). In the merge queue, the gate's script comes from main while its
`env` comes from the merge commit, so the queue run that brings in the new
format would hand main's script a multi-line value it cannot read. This change
lands first and only teaches the gate to read both spellings: a value of more
than one line is joined by `joinPathEntries` (each line a pattern alone; a line
that does not compile alone, holds two entries, or repeats one is refused), and
a single line is the pattern as it was. The workflow reads a literal block or
the old quoted line the same way. No home changes and no path changes: hygiene.

#4698 then switches the three homes, and its own queue run is read by this
code. Revert if any gate run reads a different set of paths than before.
