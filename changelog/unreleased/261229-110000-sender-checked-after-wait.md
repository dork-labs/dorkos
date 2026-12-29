---
covers:
  - 'fix(chats): a message that waited for a free agent checks its sender again before it starts'
---

### Changed

- When every agent is busy and a message waits, DorkOS checks its sender's access before starting it. If the API key that sent it stopped working, or the agent's access was taken away, the message doesn't start and DorkOS records why.
