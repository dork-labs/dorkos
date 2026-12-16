---
id: 261213-004223
title: Session hooks name the adr skills instead of the retired /adr:* commands (DOR-2146)
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-2146 moves the `/adr:*` commands to the skills `adr-audit`, `adr-create`, `adr-from-spec`, `adr-list` and `adr-review` (ADR-261213-003832). Two Claude hooks, `session-maintenance.sh` and `spec-status-sync.sh`, print a nudge naming the command to run. Only that printed text changes, from `/adr:<name>` to `/adr-<name>`; the comment in `scripts/__tests__/adr-corpus-checks.test.ts` follows. No hook's logic, wiring, exit code or timing changes, and no job, trigger or required check moves, so no metric should. Revert with the rest of the batch if the skills are ever moved back.
