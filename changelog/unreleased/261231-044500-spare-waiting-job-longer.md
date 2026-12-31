---
covers:
  - 'fix(sessions): agent work spares a chat with a waiting job for 30 minutes'
---

### Fixed

- When every Claude slot is taken, an agent's new work now waits up to 30 minutes before it closes a chat whose job is waiting in line or running. Your own messages still wait about a minute
