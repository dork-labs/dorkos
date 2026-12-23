---
id: 261222-225243
title: Retired merge wording stays out of live docs (typecheck and policy step)
kind: hygiene
status: active
actor: agent
gates:
  - wf.typecheck.typecheck
  - wf.typecheck.policy
prs: []
ratchet-release: []
field-changes: []
---

The team's rules for opening and merging a PR moved into one skill outside
this repo; the repo keeps only its own facts, in `contributing/ci.md` and the
gates. Before that, the same rules were restated in skills, briefs, heartbeats
and script comments, and each rule change left some copies behind (arming PRs
with `arm.sh` or `arm-door`, holds that wait on Security, the
`security-reviewed` label read as a sign-off, the PM waiver). An agent that
reads an old copy acts on it.

Hypothesis: once the docs sweep lands, no retired merge wording reaches `main`
in a live doc, skill, rule, script comment or workflow, and the next rule
change has one copy to edit.

Changed: `scripts/check-merge-wording.sh` reads tracked `.md`, `.mdx`, `.sh`,
`.ts`, `.mjs`, `.js`, `.yml`, `.yaml` and `.json` files with a fixed-string
`git grep`, then judges each candidate line in bash. History (ledger, ADRs,
specs, research, plans, changelog, blog, audits, `.temp/`) and a few named
files sit in `scripts/merge-wording/allowlist.txt`, each with its reason; a
line ending in a `merge-wording-allow` comment is skipped. `arm-door.sh` and
`should-arm-automerge.sh` still run, so their names pass for as long as the
files exist. "re-arm" counts only next to a PR word and never in product code,
which re-arms timers. `scripts/test-check-merge-wording.sh` (48 cases, the
`fixtures` lane) pins each rule red on the retired use and green on its live
neighbour. A new step in both `typecheck` and `policy` runs it, beside the
machine-paths step and for the same reason: both jobs are required,
unfiltered and report on `merge_group`. It takes under a second.

Comment-only rewording in `check-site-build.yml`, `check-harness-windows.yml`,
`not-held.yml`, `queue-hold-reason.yml`, `queue-repeat-guard.yml`,
`release-window.yml` and `test.yml` (and `.claude/hooks/pr-create-guard.mjs`),
which described the retired arming as current; no step, trigger or job changes.

No required check, deadline, shard, retry or coverage rule changes. Revert by
removing the two steps if it blocks a merge for anything but retired wording;
the script is safe to keep.
