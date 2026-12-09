---
covers:
  - 'fix(server): wake a chat once when its background work ends with no turn after it'
  - 'fix(server): watch every turn that ends holding work, and never wake after a deliberate stop'
  - "fix(server): a background wake runs no stronger than the chat's latest turn"
---

### Fixed

- A chat no longer goes quiet for good when the background work it was waiting on ends with nothing to wake it. If a helper or the agent's process dies and no turn follows, DorkOS checks every 15 minutes, for up to four hours, and wakes the chat once so the agent can carry on. It never does this after you, a pause or another chat stopped the work.
- When DorkOS stops a chat's background work after four hours, the chat gets one turn that tells the agent, so it can start the work again or tell you. Work started in that turn never wakes the chat a second time.
- When you stop a Claude Code reply, the agent's next turn is told that the background work that reply started stopped with it, so it doesn't wait for results that will never come.
- A chat an agent started now counts as gone quiet after 30 minutes, not 2 hours, and the agent hears at its next heartbeat. While the agent has an open promise, its heartbeat runs at least every 30 minutes, outside working hours too.
