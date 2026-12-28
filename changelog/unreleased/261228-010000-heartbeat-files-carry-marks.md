---
covers:
  - "feat(heartbeats): record changes to agents' own files, and carry a HEARTBEAT.md's mark"
  - 'fix(heartbeats): make the agent file code pass the typecheck'
---

### Added

- Activity now shows each change to an agent's `HEARTBEAT.md`, `SOUL.md`, `AGENTS.md` and `CLAUDE.md`: which chat made it, and whether that chat had read outside text.
- A heartbeat that runs from a `HEARTBEAT.md` changed by such a chat follows your **Outside text** setting, just like a message from that chat. After you read the file, you can clear this on the agent's Heartbeat page.
