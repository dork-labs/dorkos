---
id: 261217-223500
title: The census checks workflow names and workflow_run listeners
kind: hygiene
status: active
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

Workflow names had no rule. 19 of 65 files had a `name:` that was not the file
stem, and nothing grouped the files by what they do. A `workflow_run` listener
matches a `name:`, and a name that matches nothing fails silently: the listener
never fires and nothing says so. Dorian approved the cleanup on 2026-12-17.

The census (in the required `typecheck` job) now checks three rules, written in
`contributing/ci.md`, "Naming workflows":

1. `name:` equals the file stem, in kebab-case.
2. The stem starts with `ci-`, `check-`, `queue-`, `release-`, `security-`,
   `review-` or `desktop-`, unless a job reports a required context (worked
   out from `ci/required-checks.json`) or the file is pinned in the new
   `ci/workflow-names.yaml` with the reason (`pr-gates.yml`, `not-held.yml`,
   `release-window.yml`, `release-publish.yml`, `publish-community.yml`, and
   `claude-code-review.yml`, whose rename could get no automated review).
3. Every `workflow_run: workflows:` entry names a workflow that exists.

This lands after the four unused workflows are removed (ledgers 261217-220500
and 261217-221500). The 34 files that still break rule 1 or 2 are listed as
`pending` in
`ci/workflow-names.yaml`. That list may only shrink: the census refuses a row
that now conforms, names no file, or was not on it when the rules landed. Each
rename PR removes its own rows. `ci/workflow-names.yaml` is behind the fence,
like the census allowlist.

No workflow changes here, and the check reads files only. Nothing measurable
should move: hygiene. Revert if the check reds a PR that broke none of the
three rules.
