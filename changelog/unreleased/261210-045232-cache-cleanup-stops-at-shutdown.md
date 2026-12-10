---
covers:
  - 'fix(marketplace): stop the package cache cleanup at shutdown (DOR-2484)'
---

### Fixed

- Stop the marketplace's package cache cleanup when DorkOS shuts down or restarts. No new cleanup starts once shutdown begins, and one already deleting finishes before DorkOS lets go of its data folder (DOR-2484)
