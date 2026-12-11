---
covers:
  - "fix(agents): the data folder, its agents and workspaces folders, and the home folder can't become an agent's folder (DOR-4102)"
---

### Fixed

- A new agent can no longer live in your home folder or in DorkOS's own data folder. Every agent shares those, so DorkOS now asks you to pick a folder of the agent's own.
