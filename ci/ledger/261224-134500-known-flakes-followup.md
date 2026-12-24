---
id: 261224-134500
title: known-flakes drops codex-browser-fixture and lists live-connections
kind: hygiene
status: proposed
actor: agent
gates: [wf.queue-flake-rerun.rerun]
prs: []
ratchet-release: []
field-changes: []
---

DOR-5098, list upkeep for 261224-001832 (flake-rerun). `codex-browser-fixture.test.ts` comes off `ci/known-flakes.txt`, because #6190 fixed it on main with load-ceiling timeouts, as its entry said it would. One file goes on: `auth/__tests__/live-connections.integration.test.ts` failed alone on #6190 (run 51559804398, attempt 1), which does not touch it, and passed on the re-run. (`replay-isolation.test.ts` was considered and dropped: #6183 itself now carries its load-ceiling fix.)

No script or workflow change. The list's `check-list` command and the 127 flake-rerun fixtures pass.
