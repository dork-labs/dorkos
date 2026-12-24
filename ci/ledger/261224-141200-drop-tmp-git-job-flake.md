---
id: 261224-141200
title: Drop the /tmp/.git codex-sandbox signature from the known job flakes
kind: hygiene
status: proposed
actor: agent
gates: [wf.queue-flake-rerun.rerun]
prs: []
ratchet-release: []
field-changes: []
---

DOR-5098, closing out 261224-073000. That entry listed the codex-sandbox race
(`ENOENT: no such file or directory, stat '/tmp/.git'`) in `ci/known-job-flakes.txt` until the
product fix landed. Both places that stat a vanishing `.git` now treat it as absent: the folder
itself (#6183) and its `commondir` (this PR). The line goes, and so does the
`scripts/test-flake-rerun.sh` fixture that required it; the table and the re-run logic stay.

Hypothesis: with both sites fixed, that error no longer appears. Check: no codex-sandbox failure
whose log holds it in the next 20 `test` runs on pull requests, the merge queue and main.

Revert (put the line back) if it does appear: there is a third site, and the race needs another fix.
