---
covers:
  - 'fix(evals): require complete Docker inspection replies for cleanup'
---

### Fixed

- Docker evals now report a cleanup failure if the connection drops before Docker confirms that the container stopped or was removed.
