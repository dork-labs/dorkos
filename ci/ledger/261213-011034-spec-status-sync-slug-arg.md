---
id: 261213-011034
title: spec-status-sync passes the spec slug to node as an argument
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

The `spec-status-sync.sh` PostToolUse hook now passes the spec slug and ADR manifest path to its `node -e` counts as arguments (`process.argv`), and handles only slugs matching `[A-Za-z0-9._-]+`, which every spec folder in the repo already fits. Four cases join `.claude/scripts/__tests__/spec-status-sync-hook.test.ts`: a slug outside that set is skipped, the extraction reminder fires only for a spec with no ADRs, and the review reminder counts that spec's proposed ADRs.

Hypothesis: the hook's output is unchanged for every real spec, and no job, trigger, timing or required check moves, so no metric should. Revert if a spec folder name ever needs a character the pattern refuses.
