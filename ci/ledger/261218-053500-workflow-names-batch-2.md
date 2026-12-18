---
id: 261218-053500
title: Five upkeep workflows move to the ci- group
kind: hygiene
status: active
actor: agent
gates:
  - wf.ci-build-cache.test-builds
  - wf.ci-build-cache.browser-builds
  - wf.ci-build-cache.prune
  - wf.ci-cache-cleanup.cache-cleanup
  - wf.ci-neon-preview-sweep.sweep
  - wf.ci-dependabot-lockfile-repair.find-pr
  - wf.ci-dependabot-lockfile-repair.repair-lockfile
  - wf.ci-dependabot-lockfile-repair-request.request
prs: []
ratchet-release: []
field-changes: []
---

Rename batch 2 of the naming rule (ledger 261217-223500, `contributing/ci.md`,
"Naming workflows"). Each file and its `name:` take the `ci-` prefix:

- `build-cache.yml` → `ci-build-cache.yml`
- `cache-cleanup.yml` → `ci-cache-cleanup.yml`
- `neon-preview-sweep.yml` → `ci-neon-preview-sweep.yml`
- `dependabot-lockfile-repair.yml` → `ci-dependabot-lockfile-repair.yml`
- `dependabot-lockfile-repair-request.yml` → `ci-dependabot-lockfile-repair-request.yml`

The repair's `workflow_run` listener follows the request's new name, and the
census checks it. Gate ids in `ci/gates.yaml` and the seven live ledger entries
that name them move to `wf.ci-*`, so the steward's series for these gates start
fresh. Paths in scripts, tests, skills and comments follow. The five rows leave
`pending` in `ci/workflow-names.yaml`.

Unchanged on purpose: job ids, concurrency group names, cache keys (none uses
the workflow name), and the comment in `claude-code-review.yml` that names the
old repair file (the review action refuses a PR that changes that file).

A renamed file is a new workflow to GitHub: run history starts again, and the
old entries stay in the Actions list until their runs are deleted. Required
check names are job names, so none changes. Land with no Dependabot PR in the
middle of a repair. A Dependabot PR whose run started before this lands still
reports the old request name, so main's repair skips it; a Dependabot rebase
fixes that.
