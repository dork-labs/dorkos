---
id: 261207-130650
title: a PR left out of the queue with auto-merge on and every required check green is enqueued
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.queue-reentry.sweep
prs: []
hypothesis:
  metric: tracked.stuck-green
  baseline: 7
  baseline_source: 'Timelines of dork-labs/dorkos (GraphQL timelineItems, 2026-12-07): #5237 #5238 #5241 #5242 #5251 #5254 #5258 had auto-merge on and every required check green from 2026-12-05 ~06:35Z and were queued only when a person turned auto-merge off and on, 2026-12-07 12:37Z (about 54 hours each). Earlier, #4968 waited 9 hours on 2026-12-02 with merge state BLOCKED and every required check green.'
  target: 0
  after_days: 14
ratchet-release: []
field-changes: []
---

GitHub sometimes never puts a pull request into the merge queue although its auto-merge is on and
every required check is green, and nothing re-triggers it. A person had to notice and toggle
auto-merge. DOR-5633.

The change adds a third path to the queue-reentry sweep (entry 261124-152032). For each open,
non-draft pull request into `main` from this repository, not held and not in the queue: when
auto-merge has been on for at least 30 minutes (`STUCK_MINUTES`), it is MERGEABLE with merge
state CLEAN, BLOCKED, HAS_HOOKS or UNSTABLE, every required check is green on the head (the
names in `ci/required-checks.json` plus any check GitHub marks required, read with the same rule
as the ejection path, including the #4054 newer-run rule), the last of them finished at least 10
minutes ago (`STUCK_SETTLE_MINUTES`), and nobody but the merge-tail app turned auto-merge off or
dequeued it since it was armed, the sweep calls `enqueuePullRequest` pinned to that head (never
a jump). It logs who armed it first, tries once per head (a note on the pull request carries the
marker, whether the call worked or not), at most 5 a sweep (`STUCK_MAX_PER_SWEEP`, the rest
deferred), and a refusal prints the fixed line `::warning title=queue-reentry::stuck-green
enqueue failed #<n> head=<sha>` for the digest and alarm. The sweep still never fails.

Dependency: queue-reentry consumes the merge-tail App key from the `automation` environment.
When that key moves into another environment pinned to `main` (Security's F2 work), the
queue-reentry job must declare that environment, or it gets no token and all three paths stop
without a red run. The workflow says the same next to its token step.

Measured by hand (`tracked.stuck-green`, new here) at readings through 2026-12-21: no pull request
with auto-merge on and every required check green should wait more than 45 minutes outside the
queue. Revert if the sweep queues a pull request with a required check that is not green, one a
person took out or turned auto-merge off on, a head twice, or a held one; or if its enqueue calls
are refused more often than they work.
