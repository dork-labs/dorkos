---
covers:
  - 'fix(relay): save each new chat before delivering its message'
---

### Fixed

- When a connection starts a fresh chat for a message, DorkOS saves the chat before handing the message to the agent.
