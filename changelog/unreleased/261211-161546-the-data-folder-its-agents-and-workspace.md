---
covers:
  - "fix(agents): the data folder, its agents and workspaces folders, and the home folder can't become an agent's folder (DOR-4102)"
  - 'fix(agents): the shared-folder refusal is its own error, so a test fake without BoundaryError still loads (DOR-4102)'
  - "fix(agents): discovery and sync skip a shared folder's manifest, and folder names compare case-folded on macOS and Windows (DOR-4102)"
---

### Fixed

- A new agent can no longer live in your home folder or in DorkOS's own data folder. Every agent shares those, so DorkOS now asks you to pick a folder of the agent's own.
