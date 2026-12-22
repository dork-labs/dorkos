---
covers:
  - 'feat(rooms): canvas changes, merges, names and new members in a room with people outside the team ask first after outside words (fewer asks)'
  - 'refactor(rooms): the merge, title and topic holds live with the other room-write holds (fewer asks)'
  - "fix(rooms): a control_ui command that can't be read holds in a marked turn (fewer asks)"
---

### Changed

- When an agent has read words from outside your team in a turn, more of what it does in a room with anyone outside the team in it now asks you first, the same way a post does: putting or changing something on the room's canvas, merging work into the room's files, and renaming the room or changing its topic. Bringing someone from outside your team into a room, or opening a room with them, asks too. If nobody can answer, it's refused. Rooms where everyone is your team work as before.
- In a chat set to Full, these room changes now ask too when the room has someone outside your team, as a room post already does.
