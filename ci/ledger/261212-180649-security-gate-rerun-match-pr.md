---
id: 261212-180649
title: security-review-initialize re-runs only this PR's own security-gate run, never another PR's at the same sha
kind: hygiene
status: reverted
actor: agent
gates:
  - wf.security-review-initialize.initialize
prs: []
ratchet-release: []
field-changes: []
---

The "Re-run security-gate for this head" step that ledger 261208-100255 added (#5394) listed `security-gate` runs by
head sha and re-ran the newest. A sha is not a pull request: a fork PR opened at the same commit has its own, newer
run there, so the step re-ran the fork's run and left this PR's red gate for a hand re-run. It gained the fork
nothing (same reviewed code), so Security filed it as a Should, not a Must (Dec 12, on #5394 and marketplace #215).

The pick now lives in `.github/scripts/security-gate-rerun.jq`, with fixtures in `security-gate-rerun.test.mjs`: a
run counts only if its head repository is this one and GitHub links it to the PR being judged. A fork PR's runs carry
no linked PR, so a dispatched fork PR's gate is re-run by hand, as before #5394.

Hypothesis: only which run the step picks changes, and only when two PRs share a head sha. No trigger, permission,
job or required check moves, so `tracked.security-review-verdict-rate` should not. Revert if the step stops re-running
same-repo PRs' gates (its log says "Nothing to re-run" where a failed run for this PR exists).

Retired 2026-12-19 with the workflow it changed (ledger 261219-225240): pr-gates is Security's only check.
