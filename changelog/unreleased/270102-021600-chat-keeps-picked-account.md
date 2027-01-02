---
covers:
  - 'fix(runs): a chat keeps its picked account until a turn finishes (DOR-5849)'
  - "fix(runs): only a person's own send carries their picked account (DOR-5849)"
---

### Fixed

- A new chat keeps the Claude account you picked until its first reply finishes, including after a retry or a restart (DOR-5849)
