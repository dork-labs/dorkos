---
id: 261224-073000
title: codex-sandbox runs its five native Codex files one at a time (stopgap for a /tmp/.git race)
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

The `codex-sandbox` job of `test.yml` failed 4 of 14 runs from Dec 23 12:00Z to Dec 24 07:00Z (#6177,
#6138, two merge-queue entries at 05:46Z, which were ejected). Each time, the first
`background-endings.binary.test.ts` turn failed with `could not open the turn … ENOENT stat '/tmp/.git'`,
and its six cases cascaded. The Codex policy in the same log lists deny globs under `/tmp/.git/**`, so
`/tmp/.git` existed for a moment: `project-config-activity.ts` walks up from the session folder with
`existsSync(<dir>/.git)` and took `/tmp` as the repo root. The likely source is a sandbox run in a
parallel file (bubblewrap stubbing a protected `.git` under a writable `/tmp`). That is not proven.

Stopgap: `--no-file-parallelism` on that step, so the files no longer overlap. Cost: about +100 s per run
(app-server 150 s, endings 76 s, default-permissions 24 s, under the step's 20-minute timeout). The real
fix is product code: the walk-up stats once and treats ENOENT as absent. DorkOS Code handed that to the
D3 lead on Dec 24. When it lands, revert this.

Evaluate Jan 7: no `codex-sandbox` failure with `stat '/tmp/.git'` since this merged, and the job's
duration is within +2 min of its Dec 23 median. If the product fix has landed by then, open the revert.
