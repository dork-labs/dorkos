---
covers:
  - 'fix(shared): stop Windows file swaps from failing saves or hiding files (DOR-5802)'
  - 'fix(shared): close the review findings on the Windows swap (DOR-5802)'
---

### Fixed

- On Windows, saving agent files and schedules no longer fails because something else has the file open for a moment (DOR-5802)
- On Windows, DorkOS no longer deletes a schedule, resets an agent or blanks its notes because it looked while the file was being saved (DOR-5802)
