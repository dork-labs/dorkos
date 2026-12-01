---
id: 261201-003814
title: A stopped first review's Security details are kept aside and sent when the retry saves none
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

Security's follow-up questions on #4823 (DOR-5189). A fail verdict is refused until its details are saved,
so a first attempt that posted a fail verdict and then ran out of usage left details on disk. #4823 deleted
them before the retry, so if the retry posted nothing, the fail verdict stood on the PR and Security got no
details. Now the decision step moves them to `security-findings.first`: its only `rm -rf` is on that aside
folder, and the folder is pinned. The post step sends them only when the retry saved none, and its trap
removes both folders. Nothing measurable should move. Revert if Security ever receives a first attempt's
details for a head whose retry posted any verdict. A retry's pass discards the set-aside copy
(`review-gh.sh`, Dec 1, t2d's follow-up), and a retry's fail saves its own details, which are sent instead.
