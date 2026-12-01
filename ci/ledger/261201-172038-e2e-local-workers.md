---
id: 261201-172038
title: A local Playwright run uses 2 workers by default
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

Ops, Dec 1: a 7-worker local e2e run (Playwright's default, half the cores) took the Mac to load 62 and
8.9 of 10 GB swap. Locally `workers` is now E2E_LOCAL_WORKERS, or 2 when it's unset or invalid. CI is
unchanged (the cockpit count from E2E_CHROMIUM_WORKERS). Nothing measured in CI moves.
