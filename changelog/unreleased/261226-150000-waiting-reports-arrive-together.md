---
covers:
  - 'fix(rooms): reports waiting for one room chat arrive together in one turn (DOR-5677)'
---

### Changed

- When several chats an agent started report back while its room chat is busy, the agent now reads them all at once instead of one by one. That uses less of your plan.
