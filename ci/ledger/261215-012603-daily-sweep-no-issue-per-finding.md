---
id: 261215-012603
title: The daily sweep stops asking for a PR or a Linear issue per reviewed merge
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

The sweep issue told each reviewer to "fix forward: open a PR or a Linear issue, then tick it".
After merge there is no branch left to fix on, so most below-Must findings became Linear issues.
Review findings were 32% of new DOR issues from Sep 21 to Dec 13 and had the worst close rate
(research/20261214_issue-overproduction-root-cause.md).

The text now says: fix with a PR, note anything smaller in one comment on the sweep issue (Security keeps its notes in its private review file, never there), file a
Linear issue only for a Must, and "nothing to do" is a fine tick. Text only; no gate changes.

Baseline: about 1,125 review-finding issues filed in 12 weeks, 57% still open.
Target: review-finding issues fall below 10% of weekly intake.
Evaluate: the Monday review four weeks after merge, from the weekly net-change number.

Revert if a Must found in a sweep is lost (noted in a comment but never fixed or filed).
