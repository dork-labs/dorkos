---
id: 261213-053817
title: Release scripts, workflow text and hooks name the system-* skills (DOR-2146)
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-2146's last batch moves the `/system:*` commands to the skills `system-ask`, `system-learn`, `system-release`, `system-review` and `system-update` (ADR-261213-003832). Release tooling names `/system:release` in comments and in three printed messages: the `::error::` line in `.github/workflows/desktop-release.yml`, the finish-by-hand line in `scripts/daily-release.sh` (its pinned copy in `scripts/test-daily-release-rebackmerge.sh` changes in the same commit), and `scripts/release-watch.sh`. Each now says `/system-release`. Comments in other release scripts, `packages/cli/scripts/release-gate/release-tag.ts` and `.claude/git-hooks/changelog-populator.py` follow. No logic, job, trigger, timing or required check changes, so no metric should move. Revert with the rest of the batch if the skills are ever moved back.
