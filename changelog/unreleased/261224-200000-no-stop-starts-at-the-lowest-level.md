---
covers:
  - 'feat(sessions): an agent with no level of its own starts new chats at the lowest level (DOR-5325)'
---

### Changed

- An agent with no level set anywhere now works at the lowest level in two more places. A to-do it works on starts where every action past reading waits for you. A chat it starts from outside a chat can only read, if its app has a level for that (Plan on Claude Code), or runs at Ask first at most (Codex and OpenCode). Asking for more is refused. An agent with a level set sees no change, and new installs come with one. To set one for every agent, go to Settings → Permissions → Files & commands. Your existing API keys still reach all chats.

### Fixed

- An agent paused by a program now still names that program after DorkOS restarts.
- A key set to **Its own chats** that asks for something only you can see now says where to widen it: Settings → Login & security → Programs.
