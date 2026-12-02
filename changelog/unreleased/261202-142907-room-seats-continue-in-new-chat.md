---
covers:
  - 'feat(rooms): a room seat whose account is out goes on in a new chat through admission'
---

### Changed

- When an agent in a room is on an account that is out of usage or signed out, its turn now goes on in a new chat on another account, the same way every other kind of agent work does. The new chat starts with a summary of the old one and links back to it. The room still gets one line saying the agent moved, and it never repeats that line after a restart. (DOR-5190)
