---
covers:
  - 'fix(runtimes): a busy computer never drops a chat for "All 50 chats are busy" (DOR-5754)'
  - 'fix(runtimes): review fixes for DOR-5754: true copy, record floor, named give-up'
---

### Fixed

- A busy computer no longer turns chats away with "All 50 chats are busy". That hidden limit is gone. When the computer is full, new chats wait their turn. The Control Center now shows both real limits, agent chats at once and Claude programs running, and why each is that size.
