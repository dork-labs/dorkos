---
covers:
  - 'fix(server): wake a chat once when its background work ends with no turn after it'
---

### Fixed

- A chat no longer goes quiet for good when its background work ends with nothing to wake it. When DorkOS stops that work itself, after four hours or to make room for another chat, the chat now gets one turn that tells the agent, so it can start the work again or tell you. Work started in that turn never wakes the chat a second time.
- A chat started by another chat, which reported it was still working, now checks every 15 minutes, for up to four hours. If its work ended and nothing woke it, it gets one turn to carry on, so the chat that started it hears back.
- An agent's heartbeat now notices a quiet chat it started after 30 minutes, not 2 hours. While the agent has an open promise, it checks at least every 30 minutes, outside working hours too.
