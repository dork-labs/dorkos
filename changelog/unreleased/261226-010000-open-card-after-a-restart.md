---
covers:
  - 'fix(chat-messages): a card left open across a restart is reported once (DOR-5677)'
---

### Fixed

- When a chat started by another chat is waiting for your answer and DorkOS restarts, the chat that started it is told once that it needs you. Before, it could hear only that the work had finished, or hear about the wait twice.
