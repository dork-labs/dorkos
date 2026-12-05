---
id: 261205-120639
title: Tighten the OpenCode runtime size baseline after moving session access
kind: hygiene
status: proposed
actor: agent
gates: [wf.typecheck.typecheck, lefthook.pre-push.ratchets]
prs: []
ratchet-release: []
field-changes: []
---

The cold OpenCode list fix moves session creation/read composition into the adapter's
small session-binding module so the oversized runtime does not grow. Stock ESLint
measures 788 nonblank, noncomment lines, down from 793. Lower only that source
baseline entry; retries, budgets, required checks and all other baselines stay put.

This is bookkeeping for the smaller owning module, with no pipeline speed claim.
Revert the extraction if ownership or targeted-detail behavior regresses, then
remeasure the source rather than raising a baseline to accommodate a new feature.
