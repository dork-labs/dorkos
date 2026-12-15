---
id: 261215-212939
title: The daily release accepts a re-cut release tag, and a manual release that pins P passes DAILY_RELEASE_HOLD
kind: incident-fix
status: proposed
actor: agent
gates: [wf.daily-release.plan]
prs: []
hypothesis:
  metric: tracked.merged-to-released
  baseline: 0
  baseline_source: "Dec 15 2026, run 49650392207: since the hand re-cut of v0.153.3 (#5710) put the tag on a second chore(release) commit, every daily plan REFUSEs ('tag v0.153.3 is at 4406287388bf, which is not the commit that made VERSION read 0.153.3'), so no daily release has shipped. Baseline 0 is releases cut by the daily release since then."
  target: 1
  after_days: 7
ratchet-release: []
field-changes: []
---

Two rules in `scripts/daily-release.sh` facts/decide, both release-gate rules for Security to read.

**1. A re-cut release tag agrees** (`recut_facts` in `scripts/release/daily-release-previous.sh`).
v0.153.3 was cut by hand at c98fc9a929, fourteen PRs landed, then 4406287388
(`chore(release): v0.153.3 changelog takes in the to-do changes since the first cut (#5710)`) took
their fragments into the changelog and the tag went on it. PREVIOUS refused it because VERSION
already read 0.153.3 in its parent. The tag at T now also agrees when T has one parent, a
`chore(release): v<latest>` subject, VERSION <latest>, changes only changelog files (a subset of
release-window-check.sh's release files, by name and status; a re-cut changes no version file), and
the newest commit before T to change VERSION is the `chore(release): v<latest>` commit that made it
read <latest>. Anything else keeps the refusal. The release-branch tip check is unchanged.

**2. A manual release that pins P passes `DAILY_RELEASE_HOLD`** (PM, Dec 15). `stop()` lets the
variable through only when facts' `dispatchPinned` is true: `GITHUB_EVENT_NAME=workflow_dispatch`,
action cut, not a rehearsal, and `p` set as 40 hex (it still must SHIP in release-gate.sh via
`inputs-pin`). The cron, the backstop, rehearsals and dispatches without `p` still wait; an open
release-hold issue (a rollback's) still stops every cut.

Evaluate on 2026-12-22: the rehearsal plan decides CUT or WAIT, not REFUSE, and at least one daily
release has been cut. Revert rule 1 if a tag on a commit that is not a release (re-)cut is accepted;
revert rule 2 if a held cut ships without a pinned, gate-approved P.
