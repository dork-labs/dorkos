---
id: 261203-003930
title: Keep the Codex startup checks aligned with the error shown in chat
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.codex-binary-macos.codex-sandbox-macos
  - wf.test.codex-sandbox
prs: []
ratchet-release: []
field-changes: []
---

DOR-3964 and DOR-3955 make two startup refusals easier to act on. The existing
native cases expect the revised protected-file setup message. The simulated
app-server suite covers that message, the linked-folder refusal, and the
existing Linux namespace, Docker and generic startup cases.

Both native jobs should continue to run the same cases on the same platforms
with their existing deadlines. Revisit the assertions if either job loses a
case or reports a different error category.
