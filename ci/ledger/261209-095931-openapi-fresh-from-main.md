---
id: 261209-095931
title: docs-openapi-check.yml becomes a required workflow from main; the unbuilt security-gate rule is closed
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.docs-openapi-check.attest
  - wf.docs-openapi-check.openapi-fresh
  - wf.security-gate.security-gate
prs: []
ratchet-release: []
field-changes:
  - gate: wf.docs-openapi-check.openapi-fresh
    field: required
    from: "required status check openapi-fresh in ruleset 19893973 (the PR's own copy of the workflow decides it)"
    to: 'also org required-workflow rule "DorkOS openapi-fresh from main", .github/workflows/docs-openapi-check.yml at refs/heads/main, no bypass actors, pull_request + merge_group'
  - gate: wf.security-gate.security-gate
    field: required
    from: 'intended: org required-workflow rule "DorkOS security gate from main" (ledger 261031-204856), never created'
    to: 'not required; intent closed as superseded by pr-gates'
---

## Why

**openapi-fresh from main.** Ledger 261209-074719 limits when the merge queue may reuse an
`openapi-fresh` pass. That decision is a step in `docs-openapi-check.yml`. In a merge group, GitHub
runs the workflow file from the group commit, which includes the PR. So a PR that edits the file
can drop the step. A required workflow is picked from `main` by GitHub before the PR's file runs.
Organization rule 28474099 already does this for `pr-gates`, `not-held` and `release-window`.

**security-gate closed.** Ledger 261031-204856 planned a rule "DorkOS security gate from main". It
was never created, and `pnpm ci:census --live` has failed on its absence since then. Since DOR-5119,
`pr-gates` is Security's merge gate. It runs from `main` through rule 28474099, checks Security's
signed marker against `main`'s `ci/security/allowed_signers`, and `security-gate`'s queue leg makes
the same decision. **`pr-gates`, run from main, is Security's merge gate. Do not bring back the
security-gate rule.** Security agreed on Dec 9.

## What changes, in order

1. This entry lands first (rule 5). `ci/required-checks.json` declares the target in `workflows:`:
   "DorkOS openapi-fresh from main", the workflow at `refs/heads/main`, an empty bypass list,
   `enforced: false`. The security-gate entry is removed.
2. Dorian creates the organization rule with exactly those settings. It is a separate rule, not a
   fourth workflow in 28474099, so the three existing ruleset copies keep their workflow ids
   (`.github/scripts/required-workflow-runs.jq`).
3. A follow-up PR flips `enforced` to `true` once `pnpm ci:census --live` sees the rule active. From
   then on, `--live` goes red if the rule is switched off, gains a bypass actor, or stops being
   enforced on creation.

`openapi-fresh` stays in `contexts`; the ruleset copy's job reports under the same name. Nothing
finds `docs-openapi-check` runs by workflow id or file. If `attest-pr-check.sh`'s run lookup does
not recognise the ruleset copy, the queue runs the real check, which costs time and blocks nothing.

## Census change

The census checks every job of a required-from-main workflow. Until now it allowed no exceptions
there at all. `docs-openapi-check.yml` skips by design: the attest job runs only in a merge group,
openapi-fresh has the attested exit, and its regenerate steps follow the scope step. Each of these
skips already has a reviewed entry in `ci/census-allowlist.yaml` for the named `openapi-fresh`
context.

`checkWorkflowIntent` now takes the census's shared allowlist tracker. A reviewed entry for that
exact workflow, job and site excuses a skip. Called without a tracker, it still allows none. One
entry is new: `docs-openapi-check.yml` › `attest` (job-if). Security agreed on Dec 9, on one
condition: the gate workflows `pr-gates.yml`, `not-held.yml` and `release-window.yml` take no
exceptions. A new hard check enforces it: `required-workflow/gate-exception` refuses any allowlist
entry that names one of them.

## Why hygiene

The outcome is a reuse that cannot be talked out of the queue's decision, and no metric counts
that. `openapi-fresh`'s own numbers are unchanged by which copy of the file runs.

## Revert

Revert (this entry, then the org rule set to Disabled) if the ruleset copy of `openapi-fresh`
fails or goes missing where the repository's copy passed, on more than one PR in a week.
