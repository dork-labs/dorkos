---
title: 'Why DOR files issues twice as fast as it closes them: root causes and fix'
date: 2026-12-14
type: internal-process
status: active
tags: [linear, backlog, review, follow-ups, prioritization, flow]
---

# Why DOR files issues twice as fast as it closes them

Follows [20261214_linear-intake-vs-throughput.md](20261214_linear-intake-vs-throughput.md). That doc measured the problem: 3,478 filed and 1,941 closed in 12 weeks. Review findings are 32% of intake and have the worst close rate (57% still open), and 76% of the open pile is Should. This doc explains why it happens and what to change.

Research and proposal only. No code, no Linear writes.

## The short answer

Our rules tell reviewers **how** to report a finding, but never **where a finding that isn't fixed should go**. The only place that ever gets named is Linear. Several steps also _require_ filing: a tick that needs "a PR or a Linear issue", "file the ledger", and "file follow-up work" at every DONE. Saying no needs a person. Filing doesn't. So everything gets filed, as Should, which never expires.

Security's own rules already say the right thing: "Shoulds go in the review file, not in Linear." The rest of the system routes around that rule.

## Root causes, ranked

1. **Non-blocking findings have no home except Linear.** No review step says where a finding that isn't fixed should go:
   - `REVIEW.md` caps nits but names no destination.
   - `verifying-work` (flow) says only that an advisory finding "may stay outstanding if the PR body says so".
   - `creating-pull-requests` says "fix forward".
   - `requesting-code-review` says "Note for later".
   - `_shared.md:29` covers only Musts.

   Agents read "fix forward" and "later" as "file it".

2. **Reviewing after merge requires a PR or an issue for each tick.** `scripts/daily-sweep.sh:166`: "fix forward: open a PR or a Linear issue, then tick it here." After merge there is no branch left to fix on, so every Should becomes an issue. QA, design and Security each get a section. Security's own heartbeat says the same: `HEARTBEAT.md:17`, "fix forward (PRs or private Linear issues)".
3. **The briefs in force during the surge said to file every leftover.** `_project-lead.old-1124.md:63`: "A reviewer's leftover Shoulds and Coulds from one PR become ONE parent issue … Put this line in every helper prompt that may file." That was in force Oct 12 to Nov 23, when 2,691 were filed. It limited how many issues one PR could make. It never offered "drop it".
4. **Two steps file without exception.**
   - `orchestrating-parallel-work/SKILL.md:266-267`: "File the ledger before declaring the programme done. An unfiled follow-up is a lost one; every entry becomes a real tracker issue."
   - flow `closing-work/SKILL.md:33`: "### 4. File follow-up work" runs at every `/flow:done`.
5. **Should is the default, and it never expires.**
   - "Most items are Should" appears in `prioritization.md:18`, flow `triaging-work:55` and the groom's "mostly Should".
   - The filing paragraph copied into six agent personas says "Should = Medium, most issues" and drops "in doubt, pick the lower bucket".
   - The code reviewer's heading "Important (Should Fix)" (`.claude/agents/code-reviewer.md:128`) lands straight on Linear's Should.
6. **Saying yes is ungated, saying no is gated.**
   - Filing needs no approval.
   - Rejecting or cancelling is a "floor gate" (flow `triaging-work:165`).
   - The unattended `flow-triage` may not do it (`flow-triage:66-69`).

   That fits the data: only 6% of intake is ever Canceled or Duplicate.

**What isn't the cause:**

- **CI.** Nothing in `.github/` or `scripts/` files Linear issues, and nothing turns PR comments into issues.
- **The cloud Security lens.** It drops anything below a Must.
- **Security's current written bar.** It is right, per its review skills (`SKILL.md:42-44`): "at most one or two follow-up tickets per review … Shoulds go in the review file, not in Linear." Security confirmed (Dec 14) that it has no rule to file Shoulds. They reach Linear when a review ends with "follow-up" and a lead or the PM files it, or through older sweeps.

## Are we unusual? What others do

We are unusual in one way: **we file by default.** Others fix by default and file by exception.

- **Google: fix it now; "clean up later" rarely happens.** Its pushback guide says "unless the developer does the clean up immediately after the present CL, it never happens" and "Letting people 'clean things up later' is a common way for codebases to degenerate." The exception is a bug assigned to the author themself. <https://google.github.io/eng-practices/review/reviewer/pushback.html>
- **Google's labels for minor comments ask for no follow-up.** Nit / Optional / FYI; FYI means "I don't expect you to do this in this CL." <https://google.github.io/eng-practices/review/reviewer/comments.html>
- **Small PRs are about unrelated refactors.** Google's small-PR advice is to split those off. It isn't a reason to defer fixes to your own new code. <https://google.github.io/eng-practices/review/developer/small-cls.html>
- **Conventional Comments: every comment says if it blocks.** It marks each comment `blocking`, `non-blocking` or `if-minor` (fix if cheap, else drop). <https://conventionalcomments.org/>
- **GitLab: a follow-up needs an owner and a schedule.** The MR assignee owns follow-up issues, and each one needs a milestone, a weight and a reason. <https://handbook.gitlab.com/handbook/engineering/workflow/code-review>, <https://handbook.gitlab.com/handbook/engineering/devops/create/code-review/backend/>
- **Linear and Shape Up: keep the backlog small.** Important things come back on their own. <https://linear.app/method/introduction>, <https://basecamp.com/shapeup/2.1-chapter-07>
- **Security teams: severity sets a deadline, and accepted risk expires.** GitLab gives 30, 90 or 180 days by severity. "Accepted" carries an owner and an expiry date. <https://handbook.gitlab.com/handbook/security/product-security/vulnerability-management/sla>, <https://www.pdq.com/blog/vulnerability-remediation-sla-framework/>
- **AI reviewers are noisy by default.**
  - Only 0.9% to 19.2% of AI review comments led to changes, against 60% for valid human comments. Comments tied to specific code with a suggested fix did best. <https://arxiv.org/pdf/2508.18771>
  - CodeRabbit comments were accepted 36.4% of the time. <https://arxiv.org/abs/2607.03316>
  - PRs reviewed only by agents merged less often. <https://arxiv.org/abs/2604.03196>
  - Copilot review returns nothing in 29% of reviews, by design. <https://github.blog/ai-and-ml/github-copilot/60-million-copilot-code-reviews-and-counting/>
  - Re-reviewing on every push makes an endless loop. <https://github.com/orgs/community/discussions/189767>
- **Stale bots.** Criticised for closing outsiders' bugs (<https://drewdevault.com/2021/10/26/stalebot.html>). A label plus a grace period works (<https://blog.gradle.org/stale-issue-backlog>). Our findings are filed by our own agents, so the criticism mostly doesn't apply.

What I could not find: data on AI agents over-filing issues. I also found no sourced "20% tech-debt budget" or Boy Scout rule text worth citing.

## Dorian's point 1: where pre-PR findings go

Right: when review runs before the PR, there is no PR issue yet to hold a checklist. The fix is to make **the PR body** that home.

**Rule: fix, note, or (rarely) file.**

- **Fix it on the branch** when the finding is about code this change adds or touches. That's most findings. It is what Google does.
- **Note it** in a `Left out` section of the PR body, one line each, when the finding is real but you won't fix it in this PR. The note is searchable and nobody tracks it. If it matters, it will come back.
- **File it** only if it is a Must you can't fix in this PR (see point 2).
- **Drop it** if the reviewer was wrong; a one-line rebuttal in the review is enough.

After merge (daily sweep, Security's batch audit, design and QA reviews) the same rule applies:

- **Fix it** with a small PR.
- **Note it** in the review file (`reviews/`), as Security already does.
- **File it** only if it is a Must.

"Reviewed, nothing to do" must count as a valid tick.

## Dorian's point 2: Musts, projects, and PR size

**Rule:**

1. **A finding about code this PR adds or touches is fixed in this PR, Must or Should**, even if the PR grows. The limit is topic, not size: stay with one topic, one PR.
2. **A Must the PR can't fix** (a different area, or it needs a design call) **gets its own issue**:
   - in the **same project** as the work;
   - at **High**;
   - owned by **the same lead**;
   - fixed in a **stacked follow-up PR before the lead reports the work done**.

   It isn't "later". It is the next PR.

3. **A Should or Could that isn't fixed is a `Left out` line, never an issue.**
4. **Who confirms the Must:** the PM confirms it, as now. If the PM lowers it, it becomes a `Left out` line, not a Should issue.

## The exact lines at fault

| Where                                                                                                       | Line                                                                                       | Problem                                                                             |
| ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| `scripts/daily-sweep.sh:166`                                                                                | "fix forward: open a PR or a Linear issue, then tick it here"                              | After merge this forces an issue per finding                                        |
| security-auditor `.dork/HEARTBEAT.md:13,17`                                                                 | "file a private Linear issue" / "fix forward (PRs or private Linear issues)"               | Disagrees with its own skills' "Shoulds go in the review file"                      |
| `.temp/coord/briefs/_project-lead.old-1124.md:63` (retired; same text in `api-guardrails-lane-rules.md:65`) | "A reviewer's leftover Shoulds and Coulds from one PR become ONE parent issue"             | File every leftover; no drop                                                        |
| `.claude/skills/orchestrating-parallel-work/SKILL.md:266-267`                                               | "File the ledger … every entry becomes a real tracker issue"                               | Unconditional filing                                                                |
| flow `skills/closing-work/SKILL.md:33`                                                                      | "### 4. File follow-up work"                                                               | Unconditional, at every DONE                                                        |
| `contributing/prioritization.md:18`; flow `triaging-work:55`; the persona paragraph in 6 SOUL files         | "Most items are Should" / "Should = Medium, most issues"                                   | Should is the default and never expires; personas drop "in doubt, the lower bucket" |
| `.claude/agents/code-reviewer.md:128`                                                                       | "Important (Should Fix)"                                                                   | Review word lands on Linear's Should                                                |
| `.claude/skills/creating-pull-requests/SKILL.md:1009`; `contributing/ci.md:219`                             | "fix forward"                                                                              | Read as "file it"                                                                   |
| `.claude/skills/requesting-code-review/SKILL.md:65`                                                         | "Minor — Note for later."                                                                  | No destination                                                                      |
| flow `triaging-work:165`; `flow-triage:66-69`                                                               | rejecting/cancelling is a floor gate; "No rejecting or cancelling" unattended              | Saying no costs a person                                                            |
| `contributing/prioritization.md:66` (#5697)                                                                 | "the next finding from that PR is a checklist line on it … Only a Must gets its own issue" | Assumes the first finding gets filed, and assumes a PR issue exists before review   |
| `AGENTS.md:108`, `_shared.md:69`                                                                            | "Group small follow-ups from one PR in one parent issue"                                   | Limits the count but still assumes filing                                           |

## Proposal: three changes

1. **(Pick) One destination rule: fix, note, or file only a Must.** Put the point 1 and 2 rules in one place, `contributing/prioritization.md`, and point everything else at it:
   - `REVIEW.md`, `_shared.md` and `_project-lead.md`;
   - flow `verifying-work`;
   - `creating-pull-requests`, `requesting-code-review` and `code-reviewer`. In those three, rename "Should Fix" to "Fix in this PR" and "Note for later" to "Left out line".

   Also change:
   - `daily-sweep.sh:166` to "fix with a PR, note it in the review file, or tick 'nothing to do'";
   - Security's heartbeat, to match its skills.

   This hits the biggest source (32% of intake) at the root.

2. **Make the two always-file steps conditional.**
   - Flow `closing-work` step 4 and `orchestrating-parallel-work`'s ledger file only Musts and planned next tasks. Everything else becomes `Left out` lines in the final PR or the lead's report.
   - In the six persona paragraphs, replace "Should = Medium, most issues" with "in doubt, Could", which expires after 60 days.
3. **Make no as cheap as yes.** Let the unattended triage close agent-filed, non-Must review findings untouched for 30 days, the way Gradle does it: label first, close after a grace period, never for outside reporters or bugs. This is for later. Changes 1 and 2 stop the inflow; this one only drains the pile.

## PR #218 and #5697

- **#5697 (merged): change, don't revert.**
  - **Keep** the Monday review and the "net below zero" number.
  - **Change** line 66: a PR's leftover non-Musts become `Left out` lines in the PR body, not a checklist issue.
  - **Fix** the merged-bullet typo at line 95, where two bullets ran onto one line.
- **marketplace #218 (open, not merged): change it.** It is a useful backstop, but its refusal text sends agents to "add it to {id} as a checklist line", which keeps the file-by-default habit. Change the message to "fix it in the PR or add a `Left out` line; file nothing". Known gaps:
  - the first issue always files;
  - claiming Must escapes it;
  - the window is 24 hours;
  - `connectors_execute_write` goes around it.

  With change 1 in place it matters less. Don't merge it as is.

## How this was checked

- Instruction files were read at `origin/main` f51ee0e (Dec 14), flow at marketplace `origin/main` (Dec 13). The installed flow is 0.99.1, older than both.
- Security answered by DM on Dec 14, then was paused again.
- CI Steward could not answer: its account hit its usage limit. Its part comes from its own files (`~/.dork/agents/ci-steward/`) and the workflows.
- Web sources were fetched Dec 14. Two arXiv papers were read from their abstracts only.
