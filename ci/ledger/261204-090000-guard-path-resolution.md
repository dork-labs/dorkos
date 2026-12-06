---
id: 261204-090000
title: 'Guard hooks resolve paths against the tracked folder (heavy, merge, pr-create)'
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

Three Claude Code guard hooks compared or stat-ed paths without knowing which folder a command runs in. `heavy-command-guard.mjs` stat-ed a vitest path against the payload cwd, so `pnpm --filter <pkg> exec vitest run src/x.test.ts` and `pnpm -C <dir> exec vitest run src/x.test.ts` (package-relative paths) were refused as a directory or name filter. It now resolves the package from `pnpm-workspace.yaml` (a name, an unscoped name, a `./path`) or `-C`/`--dir`, and stats the file there; a filter that names several packages, or one it cannot resolve, still refuses. `merge-guard.mjs` and `pr-create-guard.mjs` (and the heavy guard) matched a script written by `>`/`tee` and run by `bash <file>` only when both were spelled alike, so `cat > /tmp/m.sh …; cd /tmp && bash m.sh` walked past (Security's accepted limit on #4440). They now compare the two after resolving each against the payload cwd plus every `cd` before it (`writtenFiles`, `segmentCwds` and `wasWritten` in `lib/shell-command.mjs`); a `cd` they cannot resolve falls back to file names, so it only adds refusals. The two limits Security accepted (a script prepared in an earlier Bash call that reads stdin, and a spelling the text cannot resolve) are now stated in the hooks' headers, with ruleset 19893973 and the merge queue named as the real boundary.

Baseline: targeted package-relative vitest runs were refused every time (no fixture allowed one); the `cd /tmp && bash m.sh` spelling was allowed (no fixture caught it). Target: both fixture groups pass (heavy 164 to 197 cases, merge 131 to 140, pr-create 86 to 95) and no agent report of a refused one-file package vitest run by the evaluation date, 2026-12-18. Nothing on the pipeline's timings should move. Revert if a refusal appears for a legitimate one-file run, or the resolution lets a whole suite through.
