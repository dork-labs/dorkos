---
id: 261213-040557
title: creating-pull-requests names the git-commit and git-push skills (DOR-2146)
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-2146 moves the `/git:*` and `/worktree:*` commands to the skills `git-commit`, `git-push` and `worktree-*` (ADR-261213-003832). `.agents/skills/creating-pull-requests/SKILL.md` names the commit and push entry points, so only that wording changes, from `git:commit` / `git:push` to `git-commit` / `git-push`. No gate, job, trigger or timing changes, so no metric should move. Revert with the rest of the batch if the skills are ever moved back.
