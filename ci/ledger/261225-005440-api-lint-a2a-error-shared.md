---
id: 261225-005440
title: The API lint counts the A2A routes' own error answer as a shared shape
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

The A2A routes join the API document (spec `send-to-an-agent` §11.1, DOR-5324). Their 4xx
answers are A2A's own shapes, a JSON-RPC 2.0 error object or `{ error }` for a card, because a
peer's A2A client parses them; a problem document would break every standard client. They are one
named component, `A2aError`, each A2A 4xx is a `$ref` to it, and the name joins
`SHARED_ERROR_SCHEMAS` in `scripts/api-lint/rules.ts`, as `StepUpRequired` did (ledger
`261124-124712`). An inline copy still counts. No gate's retries, shards, timeout or required
status change, so this is hygiene. Revert the entry if `A2aError` stops matching what the A2A
routes send.
