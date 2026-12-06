---
id: 261203-083726
title: Count new changelog fragments when opening a PR
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-5525. A release removes the fragments it compiles, and a repair can edit a
fragment in place. The opener now uses the same arrival rule as
`no-fragment-under-skip-label`: additions and renames into the fragment folder
count. Deletions and in-place edits do not count as arrivals. The existing path
list still covers all file changes for review and other labels.

Throwaway repositories verify that the opener accepts release deletions and
repairs, and that a newly added or renamed fragment still prevents automatic
`skip-changelog`. Revert if an arrival can open with `skip-changelog` or if the
two checks disagree on whether a release deletion is an arrival.
