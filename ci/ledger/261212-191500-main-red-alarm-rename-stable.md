---
id: 261212-191500
title: The red-main alarm watches a renamed scheduled workflow once, under its newest name
kind: hygiene
status: proposed
actor: agent
gates: [wf.ci-main-red-alarm.poll]
prs: []
ratchet-release: []
field-changes: []
---

QA's review of #5407 (ledger 261208-154120), which auto-merged before the notes landed. A
workflow renamed while both names are in the discovery window was deduplicated by file with
`unique_by`, so the name kept per file could flip between polls and open a second issue under the
other title. Discovery now takes the newest run's name per file (`group_by(.file) | map(first)`
over newest-first runs). The workflow header's wording is corrected, and one more known gap is
written down: an open schedule issue whose runs then end cancelled or skipped every time neither
closes nor comments (QA's daily watches for that). Pinned in `scripts/test-main-red-alarm.sh`
(113 checks). Nothing measurable moves.
