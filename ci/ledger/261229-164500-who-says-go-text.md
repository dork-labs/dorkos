---
id: 261229-164500
title: The release texts say that the PM's GO sits on the pull request, and QA never holds its GO for it
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

Text only, no gate changes its answer. The guide, `/system-release` and the `QA GO needed` issue
still said that the PM names P in a GO of its own and that QA waits for it (PM, Dec 16). The rule
since then (PM, Dec 29): QA's GO never waits, the PM's GO is a comment on the pull request naming
its merged head, and the release lead looks for a missing one before each cut.

- `scripts/release/qa-go-ask.sh`: the issue's text. What `parse` accepts, and when `ask` opens or
  finds an issue, stay the same.
- `contributing/ci.md`, `.claude/skills/system-release/SKILL.md`: "Who says go".
- `ci/pm-go-paths.json`: its comment only; the cases stay the same.
- Fixtures: `scripts/test-qa-go-ask.sh`.
