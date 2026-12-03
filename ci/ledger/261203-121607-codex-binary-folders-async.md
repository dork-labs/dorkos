---
id: 261203-121607
title: Await Codex folder checks in the binary suites
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.test.test-binary
  - wf.codex-binary-macos.codex-binary-macos
prs: []
ratchet-release: []
field-changes: []
---

The Codex binary fixtures now await the same folder discovery used by the
asynchronous chat startup path. The suites still exercise the existing
configuration and file-check assertions. Both hosted binary jobs should
complete on the reviewed branch before this change merges.
