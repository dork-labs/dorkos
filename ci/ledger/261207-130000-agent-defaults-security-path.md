---
id: 261207-130000
title: core/agent-defaults joins the Security path list
kind: hygiene
status: proposed
actor: agent
gates: []
prs: [5326]
ratchet-release: []
field-changes: []
---

Add `core/agent-defaults/` to the Security path list in its three tracked
copies (the security-gate workflow, the fixture and the approval helper), with
one parity case. A change there now needs Security's review, as the other
permission-reading folders do. Lanes, triggers, timeouts and required checks
are unchanged; only which paths count as Security paths grows by one folder.
No pipeline metric target changes.
