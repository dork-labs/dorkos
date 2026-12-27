---
covers:
  - "feat(api): adding and removing a package source, deciding a held-back package, keeping an update's leftover files and unlinking a dev link move onto the capability mount"
  - 'refactor(server): leave out a front-door subject nothing on this branch uses'
---

### Changed

- Adding or removing a package source, deciding on a held-back package, keeping an update's leftover files and unlinking a folder now go through the same door as DorkOS's other actions. They're still yours alone, and each waits for "Confirm it's you" exactly when it did before.
