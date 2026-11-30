---
covers:
  - 'feat(runtimes): a Codex turn cut short by a restart carries on, after the agent checks what it did (DOR-5225)'
  - 'feat(runtimes): a Codex turn cut by a restart carries on (DOR-5225)'
---

### Changed

- When DorkOS restarts in the middle of a Codex reply in a chat, the agent now carries on with that work once DorkOS is back. It picks up the same conversation and first checks what it had already done, so a step that was cut off is checked before it runs again. Before, the reply stopped and waited for you to send a message. (DOR-5225)
