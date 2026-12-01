---
covers:
  - 'feat(runs): source_deferred and account_out as wait reasons (DOR-5500)'
  - "feat(runs): a protected receipt starts with its run's own turn reference (DOR-5500)"
  - "feat(runs): a page's events start through the turn port (DOR-5500)"
  - 'feat(db): turn_runs waits on source_deferred and account_out; receipts drop turn_start_seq (DOR-5500)'
  - 'feat(db): migration 231, turn_runs waits on source_deferred and account_out; receipts drop turn_start_seq (F78) (DOR-5500)'
  - "refactor(session): the dispatcher's own claim path for a private message goes (DOR-5500)"
  - 'refactor(session): the receipts table is space side; the queue store no longer joins it (DOR-5500)'
  - "fix(session): adoption never runs a protected source's leftover row (F85) (DOR-5500)"
---

### Changed

- A page's updates to its agent now take a slot like other work, and wait for a free one when the computer is full. If the agent is paused, they wait and run when it is resumed. If the page's update limit for the hour is reached, they wait for the time the page shows. Closing the page stops an update that has not started, and moving the page to another chat moves its waiting update with it. (DOR-5500)
