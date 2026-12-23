---
covers:
  - 'fix(runtimes): a crash while a turn starts no longer shows up on the next turn (DOR-4724)'
  - 'fix(runtimes): a message waiting for a free Claude program is no longer dropped (DOR-4724)'
---

### Fixed

- When an agent's program crashed or failed to launch while starting a reply, the next message showed that old error again, even when that reply worked. Now the error stays with the reply it belongs to, and the next message starts clean.
- When every Claude program on the computer was busy, a message waiting more than 30 minutes for one was dropped. A new chat then said it never started, and its first message was lost. Now the message keeps waiting, up to 45 minutes, and runs as soon as a program is free.
