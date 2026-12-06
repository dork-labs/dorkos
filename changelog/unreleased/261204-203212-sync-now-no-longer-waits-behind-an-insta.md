---
covers:
  - "fix(harness): Sync now no longer waits behind an install's unanswered hook card (DOR-3436)"
---

### Fixed

- **Sync now finishes even while a package install is waiting for you to allow its hooks.** It used to hang, sometimes for hours, until somebody answered that card. Now it syncs everything else straight away and lists the waiting package, and the package's hooks are added once you allow them.
