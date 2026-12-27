---
covers:
  - 'feat(sessions): an agent with no level of its own starts new chats at the lowest level (DOR-5325)'
  - 'fix(todos): a to-do with no level set starts at Ask first (DOR-5325)'
  - "fix(auth): a key's refusal keeps its code (DOR-5325)"
---

### Changed

- When an agent with no level set anywhere starts a chat from outside a chat, the new chat now runs at the lowest level. It can only read, if its app has a level for that (Plan on Claude Code), or runs at Ask first at most (Codex and OpenCode). Asking for more is refused, and the answer says where to set a level. An agent with a level set sees no change, and new installs come with one. To set one for every agent, go to Settings → Permissions → Files & commands. Your existing API keys still reach all chats.

### Fixed

- An agent paused by a program now still names that program after DorkOS restarts.
- A key set to **Its own chats** that asks for something only you can see now says where to widen it: Settings → Login & security → Programs.
