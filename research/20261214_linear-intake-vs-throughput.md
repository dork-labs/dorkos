---
title: 'Linear DOR: are we filing faster than we finish?'
date: 2026-12-14
type: internal-process
status: active
tags: [linear, backlog, triage, moscow, prioritization]
---

# Linear DOR: are we filing faster than we finish?

**Yes.** Over the 12 weeks from Sep 21 to Dec 13, team DOR filed **3,478** issues and closed **1,941** (1,743 Done, 148 Canceled, 50 Duplicate). The open pile grew by **about 1,540**. We filed about **290 a week** and finished about **145 a week**: two in, one out.

The last two weeks look balanced (154 filed, 140 done), but only because filing dropped from 459 a week to 118, then 36, while agents were paused. Finishing fell too. The trend has paused, not reversed.

## How the numbers were made

- Source: Linear team DOR, read-only GraphQL through `composio execute LINEAR_RUN_QUERY_OR_MUTATION --account personal`, checked against org "DorkSpace". Pulled Dec 14 2026: every DOR issue updated since Aug 1 or still open, archived ones included (5,199 issues).
- Weeks start Monday 00:00 US Central.
- **Created** = `createdAt` in the week. **Done** = `completedAt` in the week and the issue is still in a completed state. **Canceled** and **Duplicate** = `canceledAt` in the week, split by current state type.
- **Open** = state type not completed, canceled or duplicate (the Duplicate state counts as open if you forget it).
- The scripts and the raw pull stayed in the author's scratch folder and are not committed.

## 1. Week by week

| Week of      |   Created |      Done | Canceled |    Dup |   Net open |
| ------------ | --------: | --------: | -------: | -----: | ---------: |
| Sep 21       |       279 |       226 |        8 |      0 |        +45 |
| Sep 28       |       224 |       184 |        6 |      0 |        +34 |
| Oct 5        |       130 |        99 |       24 |      0 |         +7 |
| Oct 12       |       265 |       118 |        6 |      0 |       +141 |
| Oct 19       |       196 |        45 |        4 |      0 |       +147 |
| Oct 26       |       359 |       124 |       15 |      2 |       +218 |
| Nov 2        |       373 |       110 |        3 |      6 |       +254 |
| Nov 9        |       483 |       201 |       48 |     29 |       +205 |
| Nov 16       |       556 |       267 |       11 |     11 |       +267 |
| Nov 23       |       459 |       229 |       22 |      0 |       +208 |
| Nov 30       |       118 |       100 |        1 |      1 |        +16 |
| Dec 7        |        36 |        40 |        0 |      1 |         -5 |
| **12 weeks** | **3,478** | **1,743** |  **148** | **50** | **+1,537** |

- The seven weeks from Oct 12 to Nov 23 did the damage: 2,691 filed, 1,094 done, +1,440 open.
- Closing without doing (Canceled + Duplicate) was only 198 in 12 weeks, 6% of intake. We almost never say no.
- 45% of Done issues (776 of 1,743) closed within a day of filing; the median was 1.4 days. New urgent work gets done. Old backlog mostly does not.

## 2. The open backlog now: 1,728 issues

| By state    | Count |
| ----------- | ----: |
| Triage      |   136 |
| Backlog     | 1,294 |
| Todo        |   175 |
| In Progress |   123 |

| By priority     | Count |
| --------------- | ----: |
| Urgent          |     3 |
| High (Must)     |    85 |
| Medium (Should) | 1,311 |
| Low (Could)     |   320 |
| None            |     9 |

- **76% are Should.** The pile is Shoulds, not Coulds.
- At ~145 done a week, the backlog is about **12 weeks of work** with nothing new filed.
- Rule gaps (prioritization.md says every issue has these at filing): 136 still in Triage, **821 with no size**, 14 with no project.
- Top projects by open count: Maintenance 282, Architecture 179, Agent browser profiles 90, Your DorkOS account 72.

## 3. Where new issues come from

95% of the 12 weeks' issues (3,288 of 3,478) carry an agent provenance line: agents file almost everything.

I sorted each issue into one bucket by text signals, first match wins:

| Source                  | How detected                                                                                                                     | Filed | Share | Still open |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ----: | ----: | ---------: |
| **Review finding**      | text cites a Security, Designer or QA review/PASS/Should, "adversarial review", or the title starts "Should:", "Must:", "Could:" | 1,125 |   32% |        57% |
| **Found while working** | "found while/during/by", "spotted", "seen on #", "follow-up"                                                                     |   512 |   15% |        43% |
| **Planned task**        | `task`/`decompose` label, a step-style title, or a parent issue                                                                  | 1,007 |   29% |        41% |
| **Other**               | bugs, incidents, ideas, user reports                                                                                             |   834 |   24% |        47% |

- **Follow-ups (review findings + found while working) are 47% of intake: 1,637 issues.** Counting older follow-ups still open too, they make up **876 of the 1,728 open** (51%).
- Review findings are the worst at closing: 57% still open.
- **The one-parent rule is not followed.** On 69 occasions a single PR spawned 3 or more issues on the same day (421 issues, 295 still open). The biggest two spawned 21 each.
- Check: a seeded random sample of 80 issues, read by hand, put about 40 in the follow-up buckets, matching the script's 47%.
- Limits: text signals miss findings filed without naming their source, and a few planned tasks mention a review. Treat the shares as ±5 points.

## 4. Age

- Open issues older than **30 days: 960**, **60 days: 216**, **90 days: 44**. The pile is young: it was filed in October and November.
- **Could (Low):** 320 open. Only **2** meet the 60-day close rule today (no update in 60 days). 56 Lows were filed over 60 days ago but were touched since, so their clock restarted. 118 Lows have had no update for 30+ days and will expire through mid-January if nobody touches them.
- So the 60-day rule works as written but barely bites: Lows are 19% of the pile, and any sweep that edits an issue resets the clock.

## Decision (Dec 14 2026)

The coordinator adopted #1 and #3 below. #2, the filing budget, was not adopted. In its place, the Monday review posts one weekly number: filed minus closed, with a goal of below zero. All three are written into `contributing/prioritization.md`. A same-day check for #1 is going into `flow create` (flow 0.106.0).

## Recommendations

### 1. Follow-ups go on the PR's own issue as a checklist, not as new issues. **← my pick**

The biggest source is review findings (32% of intake, 57% still open), and the one-parent rule in `contributing/prioritization.md` is broken 69 times in 12 weeks. Make it the default, enforced in `flow create`: a finding that names a PR or issue is added as a checklist line on that PR's issue (or one parent per PR) instead of a new issue. Only a Must becomes its own issue. A second issue citing the same PR within a day is refused with "add it to DOR-xxxx". If this had held, the ~845 review findings that were not High or Urgent would have been checklist lines, and intake would have been about 220 a week, not 290.

### 2. A filing budget: no more new Shoulds than last week's Done.

Throughput is about 145 a week. When the week's new Shoulds pass last week's Done count, a new finding files as **Could** (with the 60-day clock) or as **Won't**, unless the coordinator confirms it as a Must. This makes "Won't by default" real: today only 6% of intake is ever closed without doing it. Show the count in the Monday review.

### 3. Make the Monday Should review cover the Shoulds, not one project.

The rule already says the Should list is re-checked every Monday, but 1,311 open Shoulds and 960 issues older than 30 days say it isn't happening at this scale, and cleaning one project's Backlog a week cannot catch up. Each Monday the coordinator reviews every Should with no update for 30 days, issue by issue (no script, as the rule requires): promote to Must, keep with a reason, or drop to Could so the 60-day close applies. Also fill the gaps the rule already demands: the 136 in Triage and the 821 with no size.
