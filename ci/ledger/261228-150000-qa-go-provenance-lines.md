---
id: 261228-150000
title: Every provenance line in a QA GO comment is QA's
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

`scripts/release-gate.sh` (rule 5) reads QA's GO from a comment whose agent provenance lines are all QA's,
each on a line of its own. The GO line's format, who may post it and where it goes stay the same.

QA's GO comments on the ten newest `release-ok` issues carry one provenance line each, so none of them
reads differently.

Pinned in `scripts/test-release-gate.sh`.

Evaluate Jan 11: no release waited because a GO that QA posted was not read.
