---
id: 261231-014335
title: One command turns the daily release back on and wakes it
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

**Why.** Turning `DAILY_RELEASE_LIVE` back on starts nothing, because a repository variable has no
event, and GitHub drops most of `daily-release.yml`'s timer ticks. On Dec 30 a release with a green
release QA run sat behind the switch until a person started a run.

**Change.** `scripts/release/release-switch.sh on` turns the switch on, reads it back and starts one
`action=advance` run. That moves a release in flight, including a cut or rollback that stopped part
way, and never starts a new release. A queued run counts as the wake, so it starts none. It waits for a run in progress, and starts nothing if that run failed or
answered REFUSE. No workflow changes, so no gate does either.

**Not measured.** It runs only after someone turned the switch off, which is too rare to move a
metric. `tracked.release-hand-dispatches` will count its run, because a person starts it.

**Checked.** `scripts/test-release-switch.sh`, against a stubbed `gh`. It has not run on the real
switch yet.

Revert if it starts a run beside one it could see, while the switch is off, or after a run it waited
for answered REFUSE.
