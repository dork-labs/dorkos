---
covers:
  - "fix(marketplace): the approval card says whether a package's lockfile pins each npm library (DOR-2394)"
---

### Changed

- The Marketplace approval card now says, for each npm library a package downloads, whether the package's own lockfile pins its exact version or npm picks the version at install. When DorkOS can't tell, the card says nothing either way (DOR-2394)
