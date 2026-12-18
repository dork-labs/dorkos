---
id: 261218-063000
title: Two PR-flow workflows move to the queue- group
kind: hygiene
status: active
actor: agent
gates:
  - wf.queue-hold-reason.hold-reason
  - wf.queue-required-workflows-on-label.rerun
prs: []
ratchet-release: []
field-changes: []
---

Rename batch 3 of the naming rule (ledger 261217-223500, `contributing/ci.md`,
"Naming workflows"). Each file and its `name:` take the `queue-` prefix:

- `hold-reason.yml` → `queue-hold-reason.yml`
- `required-workflows-on-label-pr.yml` → `queue-required-workflows-on-label.yml`
  (its `pull_request_target` twin is long gone, so the `-pr` suffix goes too)

Gate ids in `ci/gates.yaml` and the four live ledger entries that name them
move with the files, so the steward's series for these two gates start fresh.
Paths in scripts, the PR-create hook, a `not-held.yml` comment and
`contributing/ci.md` follow. The two rows leave `pending` in
`ci/workflow-names.yaml`.

Unchanged on purpose: the `hold-reason` job (its check name is what people see,
and `queue-hold-reason` reports it as before) and the label workflow's
concurrency group. Nothing listens to either workflow by name, and neither
reports a required check. A renamed file is a new workflow to GitHub: run history
starts again.
