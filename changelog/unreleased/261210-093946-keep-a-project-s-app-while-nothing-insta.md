---
covers:
  - "fix(marketplace): keep a project's app while nothing installed for all agents carries it (DOR-3539)"
---

### Fixed

- A plugin that keeps its app for all agents now leaves it out of one agent's install only when it's already installed for all agents. If you only have it on individual agents, updating one keeps the app working.
