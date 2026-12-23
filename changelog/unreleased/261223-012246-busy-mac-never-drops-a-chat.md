---
covers:
  - 'fix(runtimes): a busy computer never drops a chat for "All 50 chats are busy" (DOR-5754)'
---

### Fixed

- A busy computer no longer turns chats away with "All 50 chats are busy". That hidden limit is gone. When work is full, new chats wait their turn and then run. The Control Center now shows both real limits: agent chats at once, and Claude programs running, with why each is that size.
