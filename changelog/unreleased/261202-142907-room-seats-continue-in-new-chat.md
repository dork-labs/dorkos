---
covers:
  - 'feat(rooms): a room seat whose account is out goes on in a new chat through admission'
  - 'feat(runs): work sent to a chat that went on elsewhere follows it there'
---

### Changed

- When an agent in a room is on an account that is out of usage or signed out, its turn now goes on in a new chat on another account, the same way every other kind of agent work does. The new chat starts with a summary of the old one and links back to it. The room still gets one line saying the agent moved, and it never repeats that line after a restart. (DOR-5190)
- When an agent's chat moved to a new chat because its account ran out, work sent to the old chat now goes to the new one, so the work stays in one place. The agent that sent it is told where it went. (DOR-5190)
