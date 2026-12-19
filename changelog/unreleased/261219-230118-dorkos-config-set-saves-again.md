---
covers:
  - 'fix(cli): dorkos config set saves again (DOR-5735)'
  - "fix(cli): keep node:http's harmless getters, and say which getHashes calls remain"
---

### Fixed

- `dorkos config set` works again. Since 0.150.0 it stopped with "Dynamic require of "http" is not supported" and saved nothing. Settings in the app were not affected.
