---
covers:
  - 'fix(server): a Never ask schedule can run the exact connector reads a person approved (DOR-4832)'
---

### Fixed

- A schedule set to Never ask can now read from a connected app. Approve one exact read for the schedule, and its runs make that read on their own. Writes and deletes still need a person.
- When a schedule can't list its connected accounts, it's now told why: something it read earlier in the run may carry words from outside your team.
