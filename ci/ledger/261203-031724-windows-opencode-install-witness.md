---
id: 261203-031724
title: Verify the Windows OpenCode managed installation on selected drafts
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.check-windows-custody-witness.stock-vitest
prs: []
ratchet-release: []
field-changes: []
---

DOR-5259 adds a managed OpenCode installation check after the stock Vitest
proof on explicitly selected x64 and ARM64 drafts. The job fills a private
npm cache with the pinned public wrapper and host packages, checks the archive
hashes, then runs the app's installer offline. The receipt identifies the
selected executable and records cleanup. The ia32 job keeps its original scope.

Check the receipts for both eligible runners at the reviewed commit. Remove
this phase if it starts on routine runs or interferes with the stock proof.
