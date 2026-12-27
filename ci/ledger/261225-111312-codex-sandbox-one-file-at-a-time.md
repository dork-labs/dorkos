---
id: 261225-111312
title: codex-sandbox runs its test files one at a time
kind: incident-fix
status: proposed
actor: agent
gates: [wf.test.codex-sandbox]
prs: []
hypothesis:
  metric: gate.wf.test.codex-sandbox.duration_p50@pull_request
  baseline: 3.9
  baseline_source: 'Wall time, in minutes, of codex-sandbox in three passing pull request runs on 2026-12-25: 229 s, 235 s and 236 s.'
  target: 6
  after_days: 14
ratchet-release: []
field-changes: []
---

Follows 261224-141200, whose check failed: the `/tmp/.git` race came back on #6264
(job 160184007542), this time inside Codex: "failed to enumerate unreadable glob paths
under /tmp/.git: No such file or directory".

The six files share the runner's real `/tmp`. Below Full, bubblewrap makes a short-lived
`/tmp/.git` there. A turn starting in another file sees it, adds rules for the secrets
inside it, and Codex then fails to start because the folder is gone. #6183 and #6209 made
DorkOS's own two reads safe. The third is in Codex's code.

`--no-file-parallelism` removes the overlap for every file at once. The other choice was to
move the fixtures out of `/tmp`, as `background-endings` did. That weakens some rows: at
Edit, a worktree's `.git` file sits outside the working folder, and only `/tmp` being
writable makes the row prove that DorkOS's rule protects it.

Cost: the files' tests take about 142 s in a row against 95 s side by side on that job, so
about one more minute. The unit shards run far longer, so pull requests that run them wait
no longer.

Check: no codex-sandbox failure whose log names `/tmp/.git` in the next 20 `test` runs. If
one appears, two sandboxes overlap inside one file, and the fix belongs there.

Added Dec 26, from the after-merge read: the cause comes from reading the code; the race was not
reproduced. #6270 (261225-173554) changed the same race an hour earlier: it moved the Full rows of
`default-permissions.binary.test.ts` to `RUNNER_TEMP`. A later failure in that file counts against both
changes; one in `app-server` or `full-start-hidden-paths` counts against this one only. Step baseline: 97 s
(job 160184007542).
