---
covers:
  - 'fix(marketplace): updates name the npm libraries a new version adds, and a new library opens the confirm step (DOR-2393)'
---

### Fixed

- Updating a package now shows the npm libraries the new version downloads, marking each one as new or changed since the version you have. Before, update approvals never mentioned them. A new library also makes the app ask before updating, even when the new version runs nothing else on its own. The install approval card lists the libraries too (DOR-2393)
