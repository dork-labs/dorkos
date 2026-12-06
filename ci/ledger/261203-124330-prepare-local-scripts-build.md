---
id: 261203-124330
title: Build missing harness outputs before the full local scripts suite
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-4995. After a frozen install on a fresh worktree, the full local scripts
suite fails at `typecheck:scripts` because its harness smoke imports the built
harness. Hosted `scripts-test` already builds that package and its workspace
dependencies.

When the full scripts suite is planned by `pnpm check verify` or
`pnpm check preopen`, build missing outputs with the same filtered Turbo build
under the local heavy lock. The lighter `scripts-repo` path does not need those
outputs. Prepared worktrees keep the same commands and do not acquire an extra
heavy slot. Hosted jobs and the Turbo verification proof counts are unchanged.

Check a fresh plan, a prepared plan and a partial build missing shared output.
The full command should propagate build refusal before running the checks.
