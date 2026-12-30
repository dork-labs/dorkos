---
covers:
  - "fix(connections): an agent hears whether a connected app's action ran, even when the answer was lost"
  - 'refactor(connectors): keep the receipt timings inside their module'
---

### Fixed

- When an answer from a connected app gets lost on the way back, DorkOS now checks whether the action ran and tells your agent, so it doesn't run twice. If the agent was only reading, it's told it can try again
