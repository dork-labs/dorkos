---
covers:
  - "feat(api): turning a chat connection back on and keeping credits out of a chat's project move onto the capability mount (DOR-4978)"
---

### Changed

- Turning a chat connection back on, and "Don't use credits in this project" on a refused credits turn, now go through the same door as DorkOS's other actions. Turning a connection on still waits for "Confirm it's you", and both still refuse agents.
