---
covers:
  - 'fix(marketplace): every path a package declares stays inside the package (DOR-2642)'
  - 'fix(marketplace): refuse a marketplace package folder that climbs out of its repo (DOR-2642)'
  - 'fix(marketplace): name the local sidecar file so the agent id census still finds it (DOR-2642)'
---

### Fixed

- A package's skills, commands and package folder must be inside the package. One that points outside it can't be approved or installed.
