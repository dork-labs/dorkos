---
id: 261212-190000
title: The gate-start alarm says when its last alert healed itself, and exits 3 for heals alone
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

The gate-start alarm (ledger 261208-120500) names a PR head whose gates never ran. On #5619 the
head `8b79de1` had no runs at 00:17Z, and the next push, `b4e876dc`, ran its gates at 00:21Z,
but nothing said so: the alert stood until someone checked by hand (PM, Dec 12).

Check 3 now also reads each PR's activity entries pushed in the previous tick's window, the head
the last tick judged. If that sha had a gate that never ran and the PR's head now is a different
sha with at least one gate run started, it prints
`healed: #N at <old> superseded by <new>, gates running`. Still stateless: the activity entries
are the record. A new head with no started gate is a `never ran` problem, never a heal.

Exit codes: 0 nothing, 1 problems (with any heals also printed), 2 GitHub unreadable, and new
**3 heals only**, so a heal never reads as a problem. The skill that forwards the lines gets an
exit-3 case through the scheduled-skill review, separately.

Pinned in `scripts/test-gate-start-alarm.sh` (21 to 30): a heal alone exits 3; a partial gate
set heals; heal plus problem exits 1 with both lines; a superseded head whose new head has no
runs is `never ran`, not a heal; a new head with only startup failures is no heal; an old head
whose gates all ran, or pushed outside the last tick's window, is no heal; the hostile-name
fixture still passes.

Evaluate Dec 26: every alert that a later push fixed within the hour is followed by one
`healed:` line, and none is printed for a head that was never alerted.
