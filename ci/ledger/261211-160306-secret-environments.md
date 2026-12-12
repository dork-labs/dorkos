---
id: 261211-160306
title: The census refuses wholesale secret reads, and Security's secrets-scope check runs from the steward's own list
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.typecheck.typecheck
prs: []
ratchet-release: []
field-changes: []
---

From Security's posture note of Dec 11 (F2, DOR-4030). Every job that reads a `secret_environments`
secret already names its environment, and the census already fails one that does not; the
collector already reds a weakened environment. Two gaps were left.

- **Census reads it could not see by name.** A workflow-level `env:` reading one of these secrets
  reaches every job, and `secrets: inherit`, `toJSON(secrets)` and a computed `secrets[...]` reach
  them without naming one. `environment-jobs.ts` now refuses all four, in jobs and in the
  workflow-level `env:`, matching `toJSON(secrets)` and `secrets[...]` only inside `${{ }}` so shell
  text never counts. No workflow does any of them today.
- **The repository-level check had no runner.** The collector's token may not list secrets, so it
  reports that part as not checked and leaves it to Security. `scripts/secrets-scope-check.sh` runs
  `packages/ci-steward/src/secrets-scope.ts`, which reuses the collector's alarm with the caller's
  token and adds what only such a token sees: each environment holds its secrets, and no
  organization or Dependabot secret has the same name. Exit 2 when a read is refused, never a pass.
  On Dec 11 it reports 4 gaps: the ten repository copies (three lines) and the four Mac signing
  secrets missing from `release`. Moving them is the owner's step (`contributing/ci.md`, "Secrets
  and environments").

Nothing measurable should move: hygiene. Revert the census part if it refuses a workflow that reads
no secret wholesale (a false match on `secrets[`), rather than widening the pattern silently.
