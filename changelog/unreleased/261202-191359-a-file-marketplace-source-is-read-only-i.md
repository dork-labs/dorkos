---
covers:
  - 'fix(marketplace): a file:// marketplace source is read only inside the directory boundary (DOR-2138)'
---

### Fixed

- DorkOS now reads a marketplace you added from a folder on your computer only when that folder is inside the folders DorkOS may use. If one stops loading, move it there. Your personal marketplace works as before.
