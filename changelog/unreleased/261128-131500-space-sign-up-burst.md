---
covers:
  - 'fix(spaces): a burst of sign-ups no longer waits on itself for database connections'
  - 'fix(spaces): list kysely as offline in the outbound census (DOR-5514)'
  - 'fix(spaces): a burst of sign-ups no longer waits on itself for database connections (DOR-5514)'
---

### Fixed

- A space server no longer stalls when many people sign up at the same moment. Before, about ten sign-ups at once could freeze every request. Now each sign-up uses one database connection. A request that can't get a connection within 10 seconds gets a "try again" answer instead of waiting forever.
