---
covers:
  - 'feat(runtimes): an OpenCode turn cut by a restart carries on (DOR-5226)'
---

### Changed

- When DorkOS restarts in the middle of an OpenCode reply in a chat, the agent now carries on with that work once DorkOS is back. It picks up the same conversation and first checks what it had already done, so a step that was cut off is checked before it runs again. Before, the reply stopped and waited for you to send a message. (DOR-5226)
