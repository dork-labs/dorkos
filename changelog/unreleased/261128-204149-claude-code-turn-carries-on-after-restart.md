---
covers:
  - 'feat(runtimes): a Claude Code turn cut short by a restart carries on, after the agent checks what it did (DOR-5229)'
---

### Changed

- When DorkOS restarts in the middle of a Claude Code reply in a chat, the agent now carries on with that work once DorkOS is back. It first checks what it had already done, so a step that was cut off is checked before it runs again. Before, the reply stopped and waited for you to send a message. Other runtimes still stop and say so. (DOR-5229)
