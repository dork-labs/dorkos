---
id: 270101-184639
title: The executed-suite gate knows the one-approval-card browser module
kind: hygiene
status: proposed
actor: agent
gates: [wf.browser-test.browser-test]
prs: [6693]
ratchet-release: []
field-changes: []
---

#6693 adds browser tests for showing one approval card at a time. They live in
`apps/e2e/tests/chat/interactive-prompts-one-card.ts`, a plain `.ts` module that
`chat-mock-prompts.spec.ts` registers, because its scenarios exist only on the
test-mode leg. The executed-suite gate
(`scripts/assert-browser-tests-executed.sh`) only accepts such a file when it is
listed in `REGISTERED_MODULES`; without it, `registered-modules.test.ts` failed
on the pull request.

The change registers the module and updates the gate's own test fixture to
match (the file, its report entry and the executed total, 24 -> 25; 66 pass).
Nothing measurable should move: the gate holds the new module to the same
standard as the others. Revert only if the module is removed or becomes a
`*.spec.ts`.
