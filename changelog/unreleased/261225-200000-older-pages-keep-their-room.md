---
covers:
  - 'fix(publishing): an older page finds the room whose own chat published it, and keeps it (DOR-5777)'
---

### Fixed

- A page published before 0.163.0 now shows its room even if the agent has since moved to a fresh chat there. Once DorkOS finds a page's room, the page keeps it.
