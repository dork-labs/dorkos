---
covers:
  - 'fix(cli): the "Still updating" reminder keeps ticking through the backup (DOR-5688)'
---

### Fixed

- In a terminal, `dorkos` now prints "Still updating" every 30 seconds through the whole data update, including the backup, so a long update no longer looks stuck.
