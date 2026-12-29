---
id: 261228-235843
title: The Codex key test stops Codex before it reads the files
kind: hygiene
status: proposed
actor: agent
gates: [wf.test.codex-sandbox]
prs: []
ratchet-release: []
field-changes: []
---

Replaces the approach in 261228-225024. One test in `app-server.binary.test.ts` lists the files Codex left on disk, then
reads each one. It did so while Codex was still running, so SQLite could delete a listed side file before the read.

The test now shuts Codex down first, so the files have settled and include whatever Codex writes as it exits. The skip
for missing side files is gone: any missing file fails the test again.

Baseline: one `ENOENT` failure, on pull request 6451 (job 162074799567, Dec 28), before the skip.
Target: no `ENOENT` failure of this test, with no skip. Look again if the shutdown makes the test time out.
