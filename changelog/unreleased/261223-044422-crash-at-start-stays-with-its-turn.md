---
covers:
  - 'fix(runtimes): a crash while a turn starts no longer shows up on the next turn (DOR-4724)'
---

### Fixed

- When an agent's program crashed or failed to launch while starting a reply, the next message showed that old error again, even when it worked. Now the error stays with the reply it belongs to, and the next message starts clean.
