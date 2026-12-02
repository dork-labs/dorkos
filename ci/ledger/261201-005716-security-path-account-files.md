---
id: 261201-005716
title: Security's main path list gains the files that decide which account an agent may be put on
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

Security's ruling on DOR-3591 (2026-11-30): the files that decide which
credential an agent may be put on were on none of the three homes. They join
`security-gate.yml`'s `SECURITY_PATH_PATTERN`, its regex fixture and
`Policy.swift` as file entries, in the same order, beside the computer face:
`core/usage/account-ranking.ts`,
`core/usage/runtime-accounts.ts`, `core/usage/account-eligibility.ts`,
`runtimes/claude-code/credits-root.ts`, `runtimes/claude-code/claude-config-dir.ts`,
`runtimes/claude-code/accounts/account-login-metadata.ts`,
`health/account-signin-policy.ts`, the shared account rule
`packages/shared/src/turn-account.ts`, and the startup reader that fills its facts,
`startup/turn-account-facts.ts`. Each has a parity row whose look-alike stays off.
File entries, not folders, so look-alike files in `core/usage/` stay off. Nothing
measurable should move: PRs touching these files now wait on Security's review.
The reseat tool's filter, `rooms/reseat/reseat-accounts.ts`, needs no entry of
its own: the whole `rooms/reseat/` folder is already on the list (#4861).
Revert only with the files.
