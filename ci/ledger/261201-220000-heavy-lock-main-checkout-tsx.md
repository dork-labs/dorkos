---
id: 261201-220000
title: A new worktree's heavy job waits in the app's line through the main checkout's tsx
kind: incident-fix
status: proposed
actor: agent
gates: []
prs: []
hypothesis:
  metric: tracked.escaped
  baseline: 1
  baseline_source: 'Dec 1 2026, 15:47: t19 ran pnpm heavy bash <script> in a new worktree with no node_modules. heavy-run-lock printed "no tsx in this checkout" and ran the install beside the slot holder (a swap jump). ops: 44 worktrees were created on Nov 30, so the first heavy job of each skipped the line.'
  target: 0
  after_days: 14
ratchet-release: []
field-changes: []
---

scripts/lib/load-gate-tsx.sh: a checkout with no tsx of its own uses the main checkout's tsx and
turn.ts (the first entry of `git worktree list`), so the install waits its turn. It falls through to
the lock alone only when neither has one; it never refuses (exit 75 would block the install that gives
the checkout its tsx). Ops' design (t2, Dec 1). Revert if a job ever fails to start through the main
checkout's turn.ts.
