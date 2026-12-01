---
id: 261128-212001
title: Security's path lists cover the person gate and its startup file, and the import rule names the gate a port (C6)
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

C6 (DOR-5272) stops computer-side files importing `core/auth`. The socket
upgrade router and its credential gate, the browser viewers, the session
relay's dialer and the private browser authority now ask
`services/core/person-gate/person-gate.ts`, which `startup/person-gate.ts`
fills from `core/auth` at the first startup step. Unwired, every answer refuses.

Both files join the main list in `security-gate.yml`'s `SECURITY_PATH_PATTERN`,
its regex fixture and `Policy.swift`, and the deep list in
`SECURITY_DEEP_PATH_PATTERN`, each with a parity row and a look-alike that
stays off. Why deep: `core/auth` is deep, and these two files are now the only
way its socket gate, Wi-Fi refusal and sign-out close reach the computer side.
A one-word slip in the composition, or a yes in the unwired gate, would un-gate
every socket on an install with login on, just as a slip in `core/auth` would.

The same change names `core/person-gate/person-gate` a port of the services
import boundary (`eslint-rules/import-boundary.js`): four computer-side domains
import it, and it imports no domain. Hypothesis: no pair is added. Four
`-> core/auth` pairs go: the baseline falls from 529 pairs and 1,917
statements to 525 and 1,907. Revert only with the move itself.
