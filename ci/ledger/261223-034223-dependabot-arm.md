---
id: 261223-034223
title: a same-repository Dependabot pull request has auto-merge turned on at open
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.queue-reentry.sweep
prs: [6068, 6074]
hypothesis:
  metric: tracked.dependabot-unarmed
  baseline: 2
  baseline_source: 'Until 2026-12-22 an agent turned auto-merge on for Dependabot pull requests by hand. From 2026-12-22 no local agent touches an open pull request, and nothing else arms one: #6033 and #6061 (both hono 4.13.19 to 4.13.26) sat open with auto-merge off (GraphQL autoMergeRequest null on 2026-12-22).'
  target: 0
  after_days: 14
ratchet-release: []
field-changes: []
---

Dependabot opens its pull requests itself, so `scripts/open-pr.sh` never turns their auto-merge
on, and since 2026-12-22 no agent does either. A Dependabot pull request is a case Security signs
by hand: `pr-gates` stays red until Security's signed review is at that exact head. So turning
auto-merge on at open is safe, because auto-merge fires only once every required check, `pr-gates`
included, is green.

The change adds a fourth path to the queue-reentry sweep (entries 261124-152032 and
261207-130650). For each open pull request into `main` whose author is GitHub's own `dependabot`
bot, from a branch of this repository, not a draft, not held, auto-merge off, not in the queue
and never queued (after that the ejection path owns it), mergeable, never turned off by anyone but
the merge-tail app, and not yet armed by the app at this head, the sweep calls
`enablePullRequestAutoMerge` pinned to that head, without waiting for checks. It shares the
5-a-sweep cap with the stuck-green path, and a refusal prints the fixed line
`::warning title=queue-reentry::dependabot arm failed #<n> head=<sha>`. The sweep still never
fails.

Measured by hand (`tracked.dependabot-unarmed`, new here) at a reading on 2027-01-05: every
same-repository Dependabot pull request has auto-merge on within one sweep of opening (or a
skip reason in the sweep log), and merges within an hour of Security's sign. Revert if the sweep
arms a fork's pull request, a draft, a held one, one a person turned auto-merge off on, or one
that is not Dependabot's; or if its arm calls are refused more often than they work.

**2026-12-23, first live sweeps.** #6068 merged at 04:49Z, and every sweep after it skipped #6033
and #6061 as `history-unknown`. GitHub's `totalCount` on `timelineItems(itemTypes: ...)` counts
every timeline item whatever types were asked for (17 on #6061, which had none of the four), so
the completeness check could never pass for a pull request with no queue or auto-merge event. The
fix reads `filteredCount` instead. A dry run of the fixed sweep against the live repository armed
both.
