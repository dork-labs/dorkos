---
id: 261213-051941
title: A harness-smoke comment names the chat-self-test skill (DOR-2146)
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-2146 moves the `/chat:*` self-test commands `/browsertest` and `/browsertest:maintain` to the skills `chat-*`, `browsertest` and `browsertest-maintain` (ADR-261213-003832). The only file under a pipeline path is `scripts/harness-smoke/report.ts`, whose header comment names `/chat:self-test`; it now says `/chat-self-test`. No code, job, trigger or timing changes, so no metric should move.
