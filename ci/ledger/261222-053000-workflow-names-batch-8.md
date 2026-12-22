---
id: 261222-053000
title: The daily sweep moves to the review- group, and claude.yml is pinned
kind: hygiene
status: active
actor: agent
gates:
  - wf.review-daily-sweep.due
  - wf.review-daily-sweep.sweep
  - wf.review-daily-sweep.comparison-freshness
prs: []
ratchet-release: []
field-changes: []
---

Rename batch 8 of the naming rule (ledger 261217-223500, `contributing/ci.md`,
"Naming workflows"): `daily-sweep.yml` → `review-daily-sweep.yml`, and its
`name:` from `daily-sweep` to `review-daily-sweep`. Its comparison-freshness
job (ledger 261221-213000) moves with it.

Its slot marker is named from the file: `scripts/timed-slot.sh` writes
`timed-slot-<file stem>-<date>`, so the marker becomes
`timed-slot-review-daily-sweep-<date>`. A rename merged after a day's 17:13 UTC
sweep would not see that day's old marker and would sweep a second time. It
is queued to merge before the 17:13 UTC slot, when that day has no marker
under either name. A late merge costs little: a second sweep rewrites the same
issue, keeping its ticks, and comparison-freshness rewrites or closes its own. The call in the workflow and its fixtures in
`scripts/test-timed-slot.sh` follow.

Gate ids in `ci/gates.yaml` and the ledger entries that name them move to
`wf.review-daily-sweep.*`, so the steward's series for these three gates start
fresh. Paths in the guides, knip's comment and the comparison-freshness script
and test follow. The row leaves `pending` in `ci/workflow-names.yaml`.

`claude.yml` moves from `pending` to `pinned`. It is the twin of
`claude-code-review.yml`, which names it four times, once in an error people
see, and which a PR can change only with Security's signed review. Its `name:`
already equals its stem.

Unchanged on purpose: every job and the concurrency group (no job is a
required check), the `daily-sweep` label and issue it keeps, and
`scripts/daily-sweep.sh`. A renamed file is a new workflow to GitHub: run
history starts again.
