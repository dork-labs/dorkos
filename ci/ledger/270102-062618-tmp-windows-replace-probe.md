---
id: 270102-062618
title: A throwaway Windows run that records what a failed rename leaves behind (probe branch only)
kind: hygiene
status: active
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

`tmp-windows-replace-probe.yml` runs only on a push to
`probe/windows-atomic-replace`, for DOR-5802. It gates nothing and never merges:
the branch is deleted once the cause is known.
