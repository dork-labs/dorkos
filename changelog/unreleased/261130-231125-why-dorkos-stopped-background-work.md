---
covers:
  - "feat(chat): say why DorkOS stopped a chat's background work (DOR-3844)"
  - 'fix(chat): save the background-stop line before DorkOS closes the work (DOR-3844)'
  - 'refactor(shared): the turn_cutoff entry schema sits with the other owed-note entries, so additional-context stays under 500 lines (DOR-3844)'
---

### Added

- When DorkOS stops a chat's background jobs itself, the chat keeps a line saying how many and why: after four hours, to make room for another chat, when the agent was paused, or when this computer was unlinked. If some may still be running, or DorkOS stopped before it could check, the line says so. The agent hears about it on its next reply (DOR-3844)
