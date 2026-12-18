---
covers:
  - 'feat(marketplace): undo an approved package update by putting back the version it replaced (DOR-4852)'
  - "feat(marketplace): the update card puts a mini app's new reach first, then its changed files (DOR-4852)"
---

### Added

- An agent can now ask to undo the last update you approved for a package, such as its own mini app. You get one card, like any update. On a yes, DorkOS puts back the exact earlier version you approved before, with the same library versions when the package ships a lockfile. If those kept files changed in the meantime, nothing happens. An undo can't itself be undone; to move forward again, update as usual (DOR-4852).
