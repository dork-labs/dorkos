---
covers:
  - 'feat(api): previewing a dev link and checking one package for an update move onto the capability mount'
  - 'fix(api): an agent computer refuses the dev link preview and the package update check on every door'
---

### Changed

- Previewing a package you run from a folder (`POST /api/marketplace/dev-links/previews`) and checking one package for an update (`POST /api/marketplace/packages/{name}/update-checks`) now go through the same door as DorkOS's other actions. Their addresses, operation names and results stay the same. The app, the terminal and agents can still call them. Two things are new: each call by an agent is recorded in Activity, and an agent whose access was revoked is now refused.

### Fixed

- Trying to run a package from a folder DorkOS may not use now always gets the same answer. A shortcut that sits in, or leads to, such a folder gets it too.
