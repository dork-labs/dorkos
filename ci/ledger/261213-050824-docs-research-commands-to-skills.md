---
id: 261213-050824
title: Session and docs hooks name the docs-* and research-curate skills (DOR-2146)
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-2146 moves the `/docs:*`, `/research:curate`, `/spec:*` and `/changelog:backfill` commands to hyphen-named skills (ADR-261213-003832). Two Claude hooks print a nudge naming one of them: `check-docs-changed.sh` (`/docs-reconcile`) and `session-maintenance.sh` (`/docs-status`, `/research-curate`). Only that printed text and a few comments change, along with comments in `.github/workflows/scripts-test.yml`, `.prettierignore` and `.claude/scripts/docs-coverage-map.mjs` that name `/docs:reconcile` or its old path. No hook logic, wiring, exit code or timing changes, and no job, trigger or required check moves, so no metric should. Revert with the rest of the batch if the skills are ever moved back.
