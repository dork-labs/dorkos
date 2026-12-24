---
id: 261223-202141
title: The security path parity test stops reading the retired interim checker
kind: hygiene
status: active
actor: agent
gates:
  - wf.scripts-test.fixtures
prs: []
ratchet-release: []
field-changes: []
---

Hypothesis: dropping the comparison with the retired host-only interim checker changes no verdict, because the same test already holds the gate's list equal to the reviewed fixture.

Changed: `.github/scripts/security-path-parity.test.mjs` no longer reads `.temp/coord/security-paths-check.sh`, which Security says is dead. That branch ran only on a host where the file existed, never on CI. The test still asserts `securityPathPattern()` equals `.github/scripts/fixtures/security-path-pattern.regex`, and the deep list is still checked present.

Measured: `node --test .github/scripts/security-*.test.mjs` passes, with the same case count as before.

No required check, deadline, shard, retry or coverage rule changes. Revert by reverting the test edit.
