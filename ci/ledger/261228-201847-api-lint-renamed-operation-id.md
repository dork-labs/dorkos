---
id: 261228-201847
title: api-lint fails a stable operation whose operationId changed with no changelog note naming both ids
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-4978 (under DOR-4977). An `operationId` is the name a generated client calls an operation by, and `contributing/api-reference.md` already says that changing one is an API change. Nothing checked it. With `--base`, `check:api-lint` now compares the ids of operations that were `stable` at the base, beside the `lost-stable` comparison it already made, and fails a changed one unless a changelog fragment the change adds or edits names both ids. Lines a release moves into `CHANGELOG.md` count too, so a change that deletes fragments stays green for ids already announced. So does a revert that takes a rename and its fragment away together, which `ci-auto-revert` does. `preview` operations, and operations whose path also changed, are not judged.

Tried on the 120 commits on `main` up to `0c7608e68e` that touched the document or `CHANGELOG.md`: 8 fail, for 25 changed ids, and no release back-merge does. No gate's retries, shards, timeout or required status change, so this is hygiene.

Hypothesis: no release ships a changed id of a `stable` operation that its notes do not name, and the step's time does not move (one `git diff`, and a `git show` of `CHANGELOG.md` and of each fragment the change edits or deletes). Revert if it fails changes that rename nothing.
