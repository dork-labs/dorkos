---
id: 261130-202446
title: The Codex native jobs run the background-endings row
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-3844 adds one real-Codex file, `codex/app-server/__tests__/background-endings.binary.test.ts`.
It proves that a background command ends with what it started on every ending DorkOS chooses
(Stop, the ceiling, a pause or eviction, shutdown, authority removal), and that reclaim and the
idle reap leave running work running. Like every Codex binary file, `test-binary` excludes it, so
it joins the file list and the must-run list of both Codex native jobs: `codex-sandbox` in
`test.yml` (Linux) and `codex-binary-macos.yml`. Otherwise the fan-in's union check would go red.

Nothing measurable should move beyond about 45 s more in each Codex native job (seven rows, each
one turn plus a 3 s settle).

Revert if the Linux job shows a different process shape (the shell not a direct child of the
app-server and no `osPid`), and fix the walk before re-adding it.
