---
covers:
  - 'feat(extensions): ctx.wakes, a mini app wakes the chat that asked it to watch (DOR-3563)'
---

### Added

- A mini app that runs on its own can now wake the chat that asked it to watch something, through `ctx.wakes`. A person approves it first on the app's card ("Can wake chats that ask it to watch."), and each wake reaches the agent marked as words from outside the team. Watches survive a restart, and the same change never wakes a chat twice (DOR-3563).
