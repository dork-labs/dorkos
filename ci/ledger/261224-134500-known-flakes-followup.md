---
id: 261224-134500
title: known-flakes drops codex-browser-fixture and lists live-connections and replay-isolation
kind: hygiene
status: proposed
actor: agent
gates: [wf.queue-flake-rerun.rerun]
prs: []
ratchet-release: []
field-changes: []
---

DOR-5098, list upkeep for 261224-001832 (flake-rerun). `codex-browser-fixture.test.ts` comes off `ci/known-flakes.txt`, because #6190 fixed it on main with load-ceiling timeouts, as its entry said it would. Two files go on, each one failed alone on a PR that does not touch it:

- `auth/__tests__/live-connections.integration.test.ts` failed on #6190 (run 51559804398, attempt 1) and passed on the re-run.
- `startup/__tests__/replay-isolation.test.ts` hit the 5s default in a cold worker on #6183 at `e7767f8`. Its entry comes off in the #6190-style load-ceiling fix DorkOS Code is opening.

No script or workflow change. The list's `check-list` command and the 127 flake-rerun fixtures pass.
