---
covers:
  - 'feat(heartbeats): a heartbeat that read outside words keeps that mark on what it sends and raises (fewer asks)'
---

### Changed

- When a heartbeat has read words from outside your team, its messages now keep that mark. A note it sends reaches you only in your own one-to-one chat; for any other chat it goes to your DorkOS direct messages instead. A room message waiting for your working hours is checked again when it sends, and is dropped if someone outside the team has joined the room. A later heartbeat that reads those messages starts out marked too.
- An agent's message to a group chat, or to a chat with anyone but you, asks you first when the agent has read outside words in that turn. When nobody can answer, the message is not sent.
