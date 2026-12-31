---
covers:
  - 'fix(evals): stop waiting for health when the server exits or times out'
---

### Fixed

- Stop an eval when its server exits or misses the startup deadline, even if a health check hangs (DOR-4500)
