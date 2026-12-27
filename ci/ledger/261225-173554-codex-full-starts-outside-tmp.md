---
id: 261225-173554
title: Full starts in the Codex permissions suite use RUNNER_TEMP, not /tmp
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

`codex-sandbox` failed on #6264 (run 51813593842, Dec 25) with "failed to enumerate unreadable glob
paths under /tmp/.git: No such file or directory". #6264 does not touch Codex. The error matches the
known `/tmp/.git` race: a sandboxed command in a parallel suite makes a short-lived `/tmp/.git`, and a
Full start under `/tmp` reads it as its own Git files. #6183 and #6209 fixed DorkOS's two checks and took
the flake off `ci/known-job-flakes.txt`. This scan is inside Codex, so they do not cover it.

Rows of `default-permissions.binary.test.ts` that start at Full now get their folder in `RUNNER_TEMP`, as
`background-endings.binary.test.ts` already does. Rows below Full stay in the temp folder. The race was
not reproduced.

Still exposed: `app-server.binary.test.ts` and `full-start-hidden-paths.binary.test.ts` also start at Full
under the temp folder.

Evaluate Jan 8: no `codex-sandbox` failure naming `/tmp/.git` in `default-permissions.binary.test.ts`. One
in either other suite means moving its Full rows too. Revert if a moved row fails because of its folder.
