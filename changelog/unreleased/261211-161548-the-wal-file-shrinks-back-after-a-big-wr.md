---
covers:
  - 'fix(db): the WAL file shrinks back after a big write (journal_size_limit)'
---

### Fixed

- DorkOS's database no longer keeps a huge side file (`dork.db-wal`) after a big update. It used to stay at its largest size forever, sometimes almost 2 GB; now it shrinks back to 64 MB or less soon after.
