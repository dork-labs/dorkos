---
covers:
  - "feat(runs): a connection's event, a decided request and a hand-off's ending start through the turn port (DOR-5500)"
  - 'fix(runs): the wake hands a protected run over once while it stays in line; tests for the line, a clean stop and the wake (DOR-5500)'
  - 'fix(runs): a protected turn a restart cut is never carried on; a stop or limit settles ok, as before (DOR-5500)'
  - 'feat(runs): source_deferred and account_out as wait reasons (DOR-5500)'
  - "feat(runs): a protected receipt starts with its run's own turn reference (DOR-5500)"
  - "feat(runs): a page's events start through the turn port (DOR-5500)"
---

### Changed

- When a connected service sends an event, a connection request is decided, or a room hand-off ends, the agent's follow-up turn now waits its turn like other work. If the agent is paused, it waits and runs when the agent is resumed, where before the message was used up. It counts toward the limit on running chats and waits for a free slot. If the chat is busy, it waits until the chat is free instead of taking a place in the chat's queue, so your own queued messages run first. A service that cannot be reached is tried again after a short wait, not every second. If DorkOS restarts before the turn starts, it is kept and runs once. (DOR-5500)
