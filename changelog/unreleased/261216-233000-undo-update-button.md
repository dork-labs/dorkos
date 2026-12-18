---
covers:
  - 'feat(marketplace): an "Undo update" button on installed packages (DOR-4852)'
  - 'fix(marketplace): undo sheet names the version; per-row undo state; census entries (DOR-4852)'
  - 'chore(marketplace): Undo update waits quietly behind "Confirm it''s you" (DOR-4852)'
---

### Added

- A package whose last update you approved now has an **Undo update** button in Marketplace → Installed. One click (and "Confirm it's you", when login is on) puts back the version you had before. If the kept copy changed since the list showed it, nothing changes. Cancelling "Confirm it's you" changes nothing and shows no error (DOR-4852).
