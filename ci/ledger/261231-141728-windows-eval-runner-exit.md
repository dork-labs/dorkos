---
id: 261231-141728
title: Check Windows OpenCode cleanup when the eval runner exits
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

The Windows proof used a private launcher and an inert server. Exercise the normal launcher in both layouts and observe a real offline server after the runner exits. Rework the test if it passes with the server alive or stops the unrelated control. This changes no runner, trigger, required gate or timeout.
