---
covers:
  - "fix(release): the gate needs QA's GO for the exact P, and the daily tag waits for it (DOR-5689)"
  - 'fix(release): the daily tag lands only on the tip the gate checked (DOR-5689)'
  - 'fix(release): the gate reads pr-gates on each merge, and a rollback reuses its shipped GO (DOR-5689)'
---

### Changed

- A new version goes out only after QA has checked the exact build that ships (DOR-5689)
