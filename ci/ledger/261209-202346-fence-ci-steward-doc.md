---
id: 261209-202346
title: The steward's fence covers contributing/ci-steward.md
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

The rules trim moved the steward's reference text (the fence, census and deadlock rules, triage thresholds, the quarantine lane) out of `contributing/ci.md` into the new `contributing/ci-steward.md`. The fence named only `ci.md`, so an unattended `ci-improve/*` branch could have rewritten the moved rules. This adds the new file to `ci/steward-owned-paths.json`. Nothing measurable moves. Revert only if the text moves back into `ci.md`.
