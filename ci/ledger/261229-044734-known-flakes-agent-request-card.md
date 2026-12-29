---
id: 261229-044734
title: known-flakes lists the agent request card test for three days, beside its fix, and drops the hook card
kind: hygiene
status: proposed
actor: agent
gates: [wf.queue-flake-rerun.rerun]
prs: []
ratchet-release: []
field-changes: []
---

DOR-5098, list upkeep for 261224-001832 (flake-rerun), done the way 261226-110000 did it.

One test in `AgentRequestCard.test.tsx` waits for a line of text, then checks at once that the "Connect another account" button is gone. The card removes the button one render after the text shows, so the check can come too early. It failed alone on pull request 6451 (job 162244799900, 2026-12-29), which does not touch that code. The test now waits for the button to go.

The new line is only for pull requests that went red before the fix: the sweep can re-run each once. Remove it after 2027-01-01. The `HookApprovalCard.test.tsx` line was due out after 2026-12-28 and goes here.

No script or workflow change.
