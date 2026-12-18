---
id: 261216-145530
title: Changes to how Security's sign-off is counted need Security's signed review
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.pr-gates.pr-gates
prs: []
ratchet-release: []
field-changes: []
---

Review policy, agreed with Security on Dec 16 (CI pipeline map, item 4). `pr-gates` accepts
Security's signed review marker or the cloud `security-verdict` as Security's sign-off. For a few
pull requests only Security's own signature counts now (its signed review, or its pre-open read on
a PR the cloud review refuses, 261216-180000), on any pull request, same repository or not:

- one that changes a file deciding how Security's sign-off is counted: `SIGNED_REVIEW_PATHS` in
  `scripts/pr-gates-check.sh` (`.github/workflows/claude-code-review.yml`,
  `.github/workflows/security-verdict.yml`, anything under `ci/security/`,
  `scripts/pr-gates-check.sh`, `scripts/security-verdict-check.sh`). Names match without regard
  to case, and a rename counts under its old and new name;
- one opened by `dependabot[bot]`;
- one whose author cannot be read, whose paginated file list is not whole, or that changes 300
  files or more (too many to check one by one): these fail closed the same way.

The red check names `needs-signed-review` and prints why. An outside contribution keeps its own
reason. The queue's `signoff` mode uses the same rule. `scripts/test-pr-gates-check.sh` covers each
path, near misses, a rename, case, Dependabot with and without a signed review, an unreadable
author, a failed file read, a short file list, 299 and 300 files, and an ordinary PR with the cloud
verdict (unchanged).

Baseline: only the outside-contribution rule set the cloud verdict aside.
Target: every PR that changes these paths, and every Dependabot PR, merges with a signed review;
no same-repository PR that changes none of these paths, has another author and changes fewer than
300 files sees its `pr-gates` result change.
Evaluate 2026-12-30 from `pr-gates` runs. Revert if such a PR is ever held by this reason. Large
reformat or codemod PRs (300 files or more) are expected to need a signed review; split them, or
ask Security to sign.
