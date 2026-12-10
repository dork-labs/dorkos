---
covers:
  - 'fix(heartbeats): an agent with a stalled lane and no to-dos is checked within 30 minutes'
  - 'fix(heartbeats): the lane scan only ever brings a beat earlier'
---

### Fixed

- When a chat an agent started goes quiet, the agent now checks on it within about 30 minutes, even with no open promise and outside working hours. Before, it could wait up to 2 hours. Once it has heard about that quiet chat twice, it goes back to its usual pace.
