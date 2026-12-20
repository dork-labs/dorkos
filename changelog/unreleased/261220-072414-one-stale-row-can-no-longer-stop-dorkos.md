---
covers:
  - 'fix(startup): one stale row can no longer stop DorkOS from starting'
  - 'refactor(startup): receipt recovery moves to its own module'
---

### Fixed

- DorkOS starts even when a message from a connected app was left half-delivered long enough for that app's notification to be cleaned up. Before, that one leftover stopped DorkOS starting every time, until someone edited its data by hand. It's now settled as "outcome unknown" with a line in the log, and the rest of startup carries on.
