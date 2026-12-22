---
id: 261216-151045
title: The security path lists live in their own files, not in security-gate.yml
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

CI pipeline map, item 4, step B (agreed with Security on Dec 16). The label-era `security-gate.yml`
is being retired, but it was where every reader got Security's path list and deep-review list
(`open-pr.sh`, `text-only-scope.mjs`, `security-paths-check.mjs`, `daily-sweep.sh`,
`known-failures-cli.ts`, `security-verdict.mjs` and the gate itself, all through
`securityPathPattern()` and `securityDeepPathPattern()` in `.github/scripts/security-gate.mjs`).

Now those two functions read the lists' own files:
`.github/scripts/fixtures/security-path-pattern.regex` (already the reviewed reference, one entry per
line) and `.github/scripts/fixtures/security-deep-path-pattern.regex` (new, one line). The gate's
own run reads them from its checkout too, like its script, not from its env. `daily-sweep.yml`
sparse-checks them out. `tools/security-approve/Policy.swift` keeps its copy, held equal by
`security-path-parity.test.mjs`. `security-verdict.mjs` counts the two list files among the files
that judge a PR, as it counted `security-gate.yml` (which held them) before.

No change in which paths count. Both patterns are byte-for-byte what they were (compared before and after), and
the gate's node tests, `scripts/test-open-pr.sh`, `scripts/__tests__/text-only-scope.test.ts`,
`scripts/test-daily-sweep.sh` and ci-steward's known-failures tests pass unchanged.
`security-gate.yml` keeps both lists until it is removed, because an older base copy of
`security-gate.mjs` still reads them from its env; the parity test holds that copy equal to the
files, so nothing can drift meanwhile. The step that removes the workflow also drops it from the
`git archive` paths in `test.yml` and `browser-test.yml`, and moves `trustedBotUserId()` off it.

Revert if any reader reports a different pattern than before, or a workflow that checks out only
some files cannot find a list.
