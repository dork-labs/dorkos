---
id: 261228-225024
title: The Codex key test skips a SQLite side file that is already gone
kind: hygiene
status: proposed
actor: agent
gates: [wf.test.codex-sandbox]
prs: []
ratchet-release: []
field-changes: []
---

One test in `app-server.binary.test.ts` lists the files Codex left on disk, then reads each one. SQLite deletes its
journal when a write ends, so a listed journal can be gone before the read, and the test fails with `ENOENT`.

Only a missing `.sqlite-journal`, `.sqlite-wal` or `.sqlite-shm` file is skipped now. One that is still there is read
as before, and any other missing file still fails the test.

Baseline: one failure, on pull request 6451 (job 162074799567, Dec 28); none in the other failed runs searched since Dec 21.
Target: no `ENOENT` failure of this test. Revert if a file that is still on disk is ever skipped.
