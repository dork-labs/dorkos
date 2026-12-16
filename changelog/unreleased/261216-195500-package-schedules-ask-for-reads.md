---
covers:
  - 'feat(tasks): a package schedule asks for its connected-app reads, and a person approves the exact ones (DOR-4832)'
---

### Added

- A schedule that comes with a package can now ask to read from a connected app, such as listing your Linear issues. Its card shows which of your accounts and which exact action each read would use, and you approve them after confirming it's you. After that, its Never ask runs make those reads on their own, and nothing else. A read added in a later version of the package waits for your yes again, and a read approval ends when the schedule's other approvals do (DOR-4832).
