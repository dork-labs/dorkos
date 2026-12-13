---
covers:
  - 'fix(marketplace): the install dialog and CLI preview say whether the lockfile pins each npm library (DOR-2394)'
  - 'fix(marketplace): one npm library per line in the install dialog, per design (DOR-2394)'
---

### Changed

- The Marketplace install dialog and the `dorkos install` preview now say, for each npm library a package downloads, whether the package pins its exact version or npm picks one in the range at install, in the same words as the approval card. When DorkOS can't tell, they say nothing either way (DOR-2394)
