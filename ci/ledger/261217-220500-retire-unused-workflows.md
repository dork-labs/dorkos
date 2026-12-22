---
id: 261217-220500
title: Remove three on-demand workflows nobody runs
kind: hygiene
status: active
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

Three `workflow_dispatch`-only workflows have no caller: no skill, script,
schedule or other workflow starts them. Dorian approved removing them on
2026-12-17.

- `coverage-unique.yml` (ledger 261113-012008) never ran.
- `community-two-desktop.yml` (ledgers 261102-180949, 261102-193853,
  261102-210116) ran three times on 2026-11-02 and failed each time. The journey
  driver in `apps/e2e/community-two-desktop` stays; it is the local path the
  community launch checks use.
- `mac-browser-reading.yml` (ledgers 261104-084830, 261129-034949) ran once, on
  2026-11-04, for one Playwright bump.

Removed: the three workflows, their scripts under `.github/scripts/`, their four
gates (`wf.coverage-unique.cover`, `wf.coverage-unique.combine`,
`wf.community-two-desktop.journey`, `wf.mac-browser-reading.read`), the knip
entries and ignores that existed only for those scripts, the `LEFT_ALONE` row in
`packaged-install-publish-age.test.ts`, and the README section about running the
journey on a runner. The six earlier entries are now `reverted`.

Nothing required or scheduled changes. Their old runs stay in the Actions list
until someone deletes them.
