---
covers:
  - 'fix(shared): stop Windows file swaps from failing saves or hiding files (DOR-5802)'
---

### Fixed

- On Windows, saving agent files, schedules and settings no longer fails because something else has the file open for a moment (DOR-5802)
- On Windows, DorkOS no longer mistakes an agent file, schedule, saved key or setting for missing while it is being saved (DOR-5802)
