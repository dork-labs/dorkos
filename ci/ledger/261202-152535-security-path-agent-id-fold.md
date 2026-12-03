---
id: 261202-152535
title: Security's path list covers the agent id fold
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-5632 (S-E). Security's after-merge read of DOR-5604 found the agent id
fold decides which permission records, grants and Relay rules apply to which
agent, and none of its files was on the list. On Security's call (t2d,
2026-12-02), `SECURITY_PATH_PATTERN` (workflow, reference fixture and
`Policy.swift`, byte-identical) gains nine entries, one per line, after
`startup/test-composition/`: the boot fold step and its folder, the shared and
server fold files, the column census (`packages/db/src/agent-id-columns.ts`),
`lib/instance-id.ts`, `startup/steps/session-services.ts`, the outside-change
observer, and the notice that tells a person the fold's records disagree
(`notifications/emitters/install-id-missing.ts`). A new
`security-path-agent-id-fold.test.mjs` has a row for a real file under each,
with a look-alike that stays off. Three more fold files the review named
(`packages/relay/src/agent-subject-fold.ts`, `packages/relay/src/access-control.ts`
and `packages/mesh/src/agent-id-lookups.ts`) are already under
`^packages/(relay|mesh|…)/`, so they get parity rows and no new line. None
joins the deep list.

Hypothesis: only which PRs need Security's sign-off changes, by the PRs that
touch these files; no job, trigger, timing or required check moves, so no
metric should. Revert, with the lines, if a PR touching only these files is
ever held for a reason other than Security's read.
