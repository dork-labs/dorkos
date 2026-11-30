---
covers:
  - "feat(chat): say why DorkOS stopped a chat's background work (DOR-3844)"
---

### Added

- When DorkOS stops a chat's background jobs itself, the chat keeps a line saying how many and why: after four hours, to make room for another chat, when the agent was paused, or when this computer was unlinked. If some may still be running, the line says so. The agent hears about it on its next reply (DOR-3844)
