---
id: 261223-084118
title: Security's path list covers get_session_count's kit tool
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

C15 kit (W13), spec `computer-side-starts-alone` §5.9. `get_session_count`'s
computer-side read became a kit tool in
`services/session/running-chats/chat-count-kit-tool.ts`, which a kit runner runs on
the computer and whose answer the home trusts. The kit itself
(`services/core/capability-kit/`) is on Security's list; a kit tool that runs on
the computer must be as covered, so `SECURITY_PATH_PATTERN` (reference fixture and
`Policy.swift`, byte-identical) gains the file on its own line, and the parity test
gets a row for it, with a look-alike (`chat-count-kit-tools.ts`) that stays off.

Hypothesis: only which PRs need Security's sign-off changes, by the PRs that touch
this file; no job, trigger, timing or required check moves, so no metric should.
Revert, with the line, if a PR touching only this file is ever held for a reason
other than Security's read.
