---
id: 261203-124400
title: Attach both Windows OpenCode owners to the exact CLI release build
kind: experiment
status: proposed
actor: agent
gates:
  - wf.browser-native-release-artifact.build-windows-owner
  - wf.browser-native-release-artifact.verify-linux-handoff
prs: []
hypothesis:
  metric: gate.wf.browser-native-release-artifact.build-windows-owner.duration_p90@workflow_dispatch
  baseline: null
  baseline_source: 'The release producer on 52b6a8b854 had no Windows OpenCode owner build. Native Windows custody run 47105735861 compiled the same reviewed sources in its opt-in draft lane, outside the release workflow.'
  target: 10
  after_days: 14
ratchet-release: []
field-changes: []
---

DOR-5259. The explicit native release run compiles the x64 and ARM64 OpenCode
owner images on Windows 2022 using the pinned compiler and SDK. It attests one
manifest containing both receipt digests. The existing Linux CLI build verifies
both receipts and every image against the same checkout before making them
available in the CLI package.

The release script downloads both handoffs from the original exact tag run and
uses the same attestation validation for each. An earlier release source
without Windows owner packaging still reads only its original browser handoff.
The Windows producer has a 20-minute ceiling and adds no required PR or queue
context. This production leg verifies the artifact handoff. It does not run a
packaged Windows application or witness parent exit.
