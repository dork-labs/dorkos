---
covers:
  - 'feat(rooms): a post into a room with people outside the team asks first after outside words (fewer asks)'
  - "fix(heartbeats): a marked beat's room raise to a room with outsiders goes to its next report (fewer asks)"
---

### Changed

- When an agent has read words from outside your team in a turn, posting from that turn into a room with anyone outside the team in it (a guest, a Telegram or Slack bridge, or a shared space) now asks you first. If nobody can answer, the post is refused. A heartbeat that read outside words sends such a room message to its next report instead. Rooms where everyone is your team work as before.
