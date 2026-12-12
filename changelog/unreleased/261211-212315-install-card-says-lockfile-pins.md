---
covers:
  - "fix(marketplace): the approval card says whether a package's lockfile pins each npm library (DOR-2394)"
  - 'fix(marketplace): say pinned only when the lockfile fetches that library from the registry (DOR-2394)'
  - "refactor(marketplace): read the lockfile names from DOR-2393's NPM_PIN_FILES (DOR-2394)"
---

### Changed

- The approval card for a Marketplace install or update now says, for each npm library a package downloads, whether the package's own lockfile pins its exact version or npm picks the version at install. When DorkOS can't tell, the card says nothing either way (DOR-2394)
