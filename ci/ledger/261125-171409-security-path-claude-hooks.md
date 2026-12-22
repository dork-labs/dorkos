---
id: 261125-171409
title: .claude/hooks/ is a Security path
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

Since Nov 25 a user-level hook on this Mac runs `.claude/hooks/user-level-heavy-guard.sh` from the main checkout for
every Claude Code session, and that script runs other files in `.claude/hooks/` (the guards, `run-node-hook.sh`,
`lib/`). A change there reaches every session on every account, so it gets Security's review like the other paths in
`SECURITY_PATH_PATTERN`. The pattern gains `\.claude/hooks/` in `security-gate.yml`, the reviewed fixture and
`tools/security-approve/Policy.swift`, kept equal by the parity test; Security updates its installed local checker to
match. Per Security (Nov 25).

Retired gate ids dropped 2026-12-19 (ledger 261219-225240): wf.security-gate.security-gate; the label-era workflow is gone, its change lives on in .github/scripts/fixtures/ (the Security path lists).
