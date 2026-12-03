---
id: 261203-122417
title: Keep Turbo verification fixtures in a private load queue
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.scripts-test.harness
prs: []
ratchet-release: []
field-changes: []
---

The verification and preopen tests in `turbo-affected-base-pinned.test.ts` timed out
after 92 and 111 seconds during local checks. Their command stubs already used a
private repository lock. The wrapper now joins the app's queue first, so real
jobs and machine load could delay the stubs.

Give each fixture its own settings folder and queue with a fixed load of zero.
On the original code a stub queued behind a synthetic ticket. With this change
both fixtures held their own slots and all eight tests passed while that ticket
remained queued. The tests exercise the real wrapper and check the recorded
Turbo arguments.
Revisit the fixture if a stub reaches the caller's queue again.
