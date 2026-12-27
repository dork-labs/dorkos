---
covers:
  - 'feat(api): previewing a dev link and checking one package for an update move onto the capability mount'
  - 'fix(api): an agent computer refuses the dev link preview and the package update check on every door'
---

### Changed

- Previewing a package you run from a folder (`POST /api/marketplace/dev-links/previews`) and checking one package for an update (`POST /api/marketplace/packages/{name}/update-checks`) now go through the same door as DorkOS's other actions. Their addresses, operation names and results stay the same. The app, the terminal and agents can still call them. Each call by an agent is recorded in Activity, and an agent whose access you turned off can't use either.
- A Read only API key can't check a package for an update. A key with no level counts as Read only. To keep using a key for this, give it a higher level in Settings → Login & security → Programs, or check for updates in the app. An Ask first key waits for your yes each time.

### Fixed

- Trying to run a package from a folder DorkOS may not use now always gets the same answer. A shortcut that sits in, or leads to, such a folder gets it too.
