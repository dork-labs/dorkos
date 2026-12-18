---
id: 261204-082055
title: Record ordinary Windows smoke on selected drafts
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.check-windows-ordinary-smoke-witness.producer
  - wf.check-windows-ordinary-smoke-witness.native
prs: []
ratchet-release: []
field-changes: []
---

DOR-4500 records ordinary OpenCode project smoke through the existing Windows
owner on native x64 and ARM64. A same-run x64 producer builds the guarded owner
and the inert project fixture for both targets. Each consumer receives the exact
artifact ID and independent digests from that run and checks the reviewed
checkout before launching the fixture.

The separate draft selection is `run:windows-smoke-entry`. The project must
report exit status and both output streams and finish cleanup. The missing-
preparation arm must report the setup reason and leave the fixture unstarted.
Revert this registration if it runs on other selections or the two native
consumers cannot establish the same producer handoff.
