---
id: 261202-131705
title: The vocab gate reads comments and test titles for "Wi-Fi" (code-prose scope)
kind: hygiene
status: proposed
actor: agent
gates: [wf.typecheck.typecheck]
prs: []
ratchet-release: []
field-changes: []
---

DOR-5598 step 2 changed the prose inside the code (comments, TSDoc and test
titles) to say "network", as the copy already does (DOR-5135). To keep it that
way, `runVocabGate` now also runs `scripts/vocab-gate/code-prose.ts`: it reads
every comment and literal test title in `apps/*/src` and `packages/*/src`,
tests included, for wave 8 only. A backticked span and a word that is part of a
longer name (`allowFromWifi`, `wifi-level.ts`) never fire; generated code is
skipped. Against the base it reported 948 lines; the same two PRs rewrite all
of them, and one TSDoc line that names real Wi-Fi is a scoped allowlist entry.

Hygiene, not an experiment: the scope parses only files whose text holds the
word (about 2 seconds on this Mac), in the same step, with no new job or
required check. Revert the scope if it fires on genuine Wi-Fi references often
enough that the allowlist stops being an audit trail.
