---
id: 261203-113849
title: Check the Windows Desktop OpenCode owner package on request
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.check-windows-custody-witness.desktop-x64
prs: []
ratchet-release: []
field-changes: []
---

DOR-5259 needs evidence from the actual Windows x64 Desktop package before
merge. Desktop smoke runs on macOS and the release rehearsal builds main.
Apply `run:windows-desktop-owner` to a same-repository draft after reviewing
its current head. A push requires a fresh review and label event.

The optional job uses the release's Windows runner, native rebuild and
39-minute ceiling. It packages an unsigned directory, checks the archived
receipt and unpacked executable, and retains only build identity and hashes.
Installation and process lifetime need separate evidence. There is no new
required check. Revert if the job runs unrequested or fails to identify the
reviewed build.
