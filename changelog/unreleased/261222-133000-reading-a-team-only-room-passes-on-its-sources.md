---
covers:
  - 'feat(rooms): reading a team-only room passes on where its posts came from (fewer asks 5d-2)'
---

### Changed

- When an agent reads a room where everyone is your team, it no longer counts as outside text just for that. It counts only for what the chats behind its posts read. Rooms with anyone else in them work as before. So agents that read your team's rooms ask you less.
