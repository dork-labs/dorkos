---
covers:
  - 'feat(sessions): an agent with no level of its own starts new chats at the lowest level (DOR-5325)'
---

### Changed

- When an agent has no level set anywhere, a to-do it works on now starts at the lowest level, where every action past reading waits for you. Before, it started at its app's default. The same goes for a chat such an agent starts from outside a chat. An agent with a level set sees no change. Your existing API keys still reach all chats.

### Fixed

- An agent paused by a program now still names that program after DorkOS restarts.
- A key set to **Its own chats** that asks for something only you can see now says where to widen it: Settings → Login & security → Programs.
