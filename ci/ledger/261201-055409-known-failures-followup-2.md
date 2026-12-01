---
id: 261201-055409
title: The known-failures list reads the queue's grouping at run time and needs a first-attempt source run
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

Security's follow-ups on #4862 and #4863 (DOR-5579, entries 261201-031027 and 261201-045516):

- the tool reads main's active branch rules (`rules/branches/main`) before building a list, and gives an
  empty list unless they hold one `merge_queue` rule with `grouping_strategy` ALLGREEN; a read error or any
  other shape also gives an empty list;
- main's source run must be on its first attempt (`run_attempt == 1`), since the artifacts API names no
  attempt;
- the known/elsewhere census also scans `.github/scripts/` and scripts with no file extension;
- 261031-091500 and its proposal note that M3 must cover `merge_group.base_sha..HEAD` before HEADGREEN.

Each change only makes the list empty more often, so nothing measurable should move. Check the first queue
build's list note after merge: if it says main's branch rules could not be read, the planner's token needs a
fix, since the list is then never built.
