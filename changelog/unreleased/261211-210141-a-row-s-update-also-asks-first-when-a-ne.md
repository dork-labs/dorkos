---
covers:
  - "fix(marketplace): a row's Update also asks first when a new version changes which library versions npm fetches (DOR-2393)"
  - 'fix(marketplace): compare which library versions npm fetches against what the install recorded (DOR-2393)'
  - 'fix(marketplace): read a root node_modules or lockfile in another letter case as changed (DOR-2393)'
  - 'fix(marketplace): drop "also" from the library-versions line, per design (DOR-2393)'
---

### Fixed

- Updating a package from its row now asks you first when the new version changes which exact library versions npm fetches, even if its list of libraries looks the same. The update confirm and `dorkos update --apply` say so in one line (DOR-2393).
