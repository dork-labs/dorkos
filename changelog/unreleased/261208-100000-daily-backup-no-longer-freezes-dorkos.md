---
covers:
  - 'perf(db): the daily backup empties its copy in a worker, so it never freezes DorkOS'
---

### Fixed

- On a large install, the daily backup no longer freezes DorkOS for minutes. DorkOS keeps answering while the backup finishes.
