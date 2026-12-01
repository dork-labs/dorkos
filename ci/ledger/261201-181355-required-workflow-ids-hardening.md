---
id: 261201-181355
title: release-gate and queue-reentry check every required-workflow id and read every check-run attempt
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

Security's follow-ups to #4902. `release-gate.sh decide` refuses, and `queue-reentry.sh verdict` skips
(`required-workflows-unknown`), unless every id in `.github/scripts/required-workflow-runs.jq` is a positive
integer. `release-gate.sh facts` reads check runs with `filter=all`; `decide` still takes the latest attempt per
suite, and when both copies of a required workflow ran on P, the other copy's latest attempt must pass too.
`test-release-gate.sh` pins the six ids as literals. Nothing measurable should move. Revert the `filter=all`
read if releases refuse on a copy whose result the merge queue did not use.
