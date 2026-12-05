---
covers:
  - 'fix(marketplace): marketplace tools never tell an agent a raw error (DOR-2137)'
---

### Fixed

- When an agent's marketplace install, update, uninstall or new package fails, it's told the same plain reason you'd see in the app, never a message naming folders inside DorkOS's data folder.
