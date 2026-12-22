---
id: 261216-180000
title: Security reads a PR the cloud review refuses before it opens, and pr-gates accepts that read
kind: experiment
status: proposed
actor: agent
gates: [wf.pr-gates.pr-gates]
prs: []
hypothesis:
  metric: tracked.lens-refused-post-open-signs
  baseline: 2
  baseline_source: 'GET-only reads, PRs merged Dec 2-16 2026: the two agent PRs the cloud review refused because they edit .github/workflows/claude-code-review.yml waited after open for a per-head Security sign. #5733 opened 02:33 UTC Dec 16, signed 03:04 (31 min), merged 03:28; #4944 opened 22:00 UTC Dec 1, signed 18:35 Dec 2 (about 20.6 h), merged Dec 6. A per-head sign dies on every push or rebase (#5734 was signed twice, 75 min apart).'
  target: 0
  after_days: 30
ratchet-release: []
field-changes: []
---

Decided Dec 16 by the lead, Dorian and Security (the "decided" block in the pipeline map's Security
section; plan `docs/plan-security-read-before-open.md` in ci-steward's folder). Narrow scope: only
PRs the cloud review refuses, listed once in `ci/security/lens-refused-paths` (today only
`.github/workflows/claude-code-review.yml`, which `anthropics/claude-code-action` refuses to run
when it differs from main's copy).

- `scripts/ci/security-read.sh` builds the listing every party hashes: one line per file changed
  between the merge-base and the head, `<base-mode> <head-mode> <base-blob> <head-blob> <path>`
  from `git diff --raw --no-renames`, sorted by path in byte order. Security signs
  `dorkos-security-read v1 repo=<r> base=<ref> scope=all set=<sha256> n=<count>` with its existing
  key in a NEW namespace, `dorkos-security-read` (`sign --key <file>`; no key path is read or
  hardcoded). A rebase that changes no file's bytes or mode keeps the read; any change breaks it
  and the check names the file.
- `scripts/open-pr.sh` refuses to open such a branch without `--security-read <file>`, verifies the
  marker against the branch and origin/main's `allowed_signers`, and puts it in the body before the
  provenance line. Until main's `allowed_signers` allows the namespace it only warns.
- `scripts/pr-gates-check.sh` (main's copy, pinned by org ruleset 28474099) accepts the marker in
  place of the cloud verdict only on such a PR, only from this repository and an OWNER, MEMBER or
  COLLABORATOR author, rebuilding the change from a blobless, depth-1 fetch of the merge-base
  (GitHub's compare) and the head. Every other PR never reads the body and is decided as before.

No ruleset, required check or label changes. The code is inert until Security adds one line to
`ci/security/allowed_signers`:
`security@dorkos namespaces="dorkos-security-read" ssh-ed25519 <the same public key as its review line>`.

Fixtures: `scripts/test-security-read.sh` (listing, signing, scope, pr-gates acceptance and
open-pr). Evaluate on 2027-01-15: count the merged PRs that touched a lens-refused path and got a
Security marker after open; target 0. Revert if a marker ever passes pr-gates on a change whose
files differ from what was signed.
