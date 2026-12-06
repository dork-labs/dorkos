---
covers:
  - 'fix(marketplace): updates name the npm libraries a new version adds, and a new library opens the confirm step (DOR-2393)'
  - 'fix(marketplace): library disclosure on updates covers what npm fetches and trusts only a vouched installed list (DOR-2393)'
  - 'fix(marketplace): library lines name the version, and the update confirm names the package (DOR-2393)'
  - 'fix(marketplace): library lines name the version, and the update confirm names the package (DOR-2393)'
---

### Fixed

- Updating a package now shows the npm libraries the new version downloads, marking each one as new or changed since the version you have. Before, update approvals never mentioned them. A new library, or one that now comes from a git repository or a download link instead of a version number, makes the app ask before updating, even when the new version runs nothing else on its own. `dorkos update --apply` lists them too, and so does the install approval card (DOR-2393)
- The libraries DorkOS lists now match what npm installs: an optional library that replaces a required one of the same name, and the peer libraries npm installs along with the package (DOR-2393)
