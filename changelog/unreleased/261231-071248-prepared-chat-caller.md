---
covers:
  - 'fix(server): keep prepared chats within current caller limits (DOR-4745)'
---

### Fixed

- When an agent prepares a chat, the new chat keeps any tighter limits the original chat receives before it starts. If the caller disconnects during the final checks, DorkOS cancels the pending start. Once DorkOS commits to starting the chat, a disconnect leaves it running.
