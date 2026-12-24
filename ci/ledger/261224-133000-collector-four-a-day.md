---
id: 261224-133000
title: The ci-steward collector runs four times a day so a burst day finishes
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

The collector (`.github/workflows/ci-steward.yml`) ran once a day with a 700-request budget
(`collect.api_budget`). During the Dec 22 to 24 burst, a day was bigger than one budget. On Dec 23 there
were 309 PR heads, and the run stopped after 228 ("the request budget ran out … the next run resumes
this day"). Each daily run also had a new day to start, so Dec 22 and 23 stayed `complete: false`,
`latest.json` stayed on Dec 21, and the health check called the collector stopped (DorkOS Code, Dec 24).

It now runs at 05, 11, 17 and 23 UTC. Each run resumes whatever is late, and the concurrency group
queues overlapping runs instead of cancelling them. Six hours apart, every run's 700 requests fit
`GITHUB_TOKEN`'s 1,000 an hour. A quiet day costs about 35 requests (measured Sep 19), so the three
extra runs cost little on normal days. The budget itself is unchanged.

Evaluate Jan 7: `latest.json`'s date is never more than one day behind, including on burst days.
