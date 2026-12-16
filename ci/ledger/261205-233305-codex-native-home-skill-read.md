---
id: 261205-233305
title: The native Codex suite covers approved Home skills
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

Add one case to the existing Codex app-server binary suite. It completes a
chat after reading an approved Home skill and its declared resource from a
synthetic package. The existing Linux and macOS jobs keep their current
selection, assertions, timeouts, and required status. The added case took
about four seconds in a focused local run. No pipeline metric target changes.
