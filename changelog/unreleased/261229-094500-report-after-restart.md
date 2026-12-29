---
covers:
  - 'fix(heartbeats): send a report a restart cut off'
---

### Fixed

- If DorkOS restarts while an agent is writing its report, the agent now writes it again a few minutes later, and you get it once. Before, that report was lost until the next one was due.
