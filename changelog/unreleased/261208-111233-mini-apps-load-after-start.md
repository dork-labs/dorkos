---
covers:
  - 'perf(server): the port opens without waiting for the first mini-app scan'
---

### Changed

- DorkOS opens sooner on installs with many mini apps: mini apps finish loading just after it opens, and anything that needs them waits for them instead of showing none.
