---
covers:
  - 'feat(connectors): the shell read door runs one checked read-only Linear query'
---

### Added

- The `/flow` tool can now read Linear through an agent's own Linear connection in DorkOS, with read-only queries. Each query runs only with the Read access the person already gave that agent on that account, can't change anything in Linear, and counts as a read for the chat like any other. Every query is recorded in the audit log by its name, never its text. An answer over 1 MB is refused with nothing kept. (DOR-5645)
