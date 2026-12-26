---
covers:
  - 'fix(rooms): a spin-off still reports back after its room chat changes account (DOR-5677)'
---

### Fixed

- When an agent's chat in a room switches to another account, reports from the chats it started still reach it.
- A message that waited for a chat and then couldn't reach it now shows as failed, with the reason.
