---
covers:
  - "fix(sessions): hardening for a key's reach, continued (DOR-5325)"
---

### Changed

- Apps that connect to DorkOS with the local token or `MCP_API_KEY` can now open only their own chats. Their tools for schedules, chat connections, Relay, activity, to-dos and agent setup stop working. To get those back, turn on login in Settings → Login & security, make a key under Programs, set **What it may read** to **All chats**, give it the level it needs, and use that key in the app.
