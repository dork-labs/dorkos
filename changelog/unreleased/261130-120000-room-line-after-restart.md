---
covers:
  - "feat(rooms): a room turn's line is written from saved facts, and a turn a restart cut says so"
  - "fix(rooms): the frame's decision on a turn's line stands when its run is recorded ended after it"
  - "fix(rooms): a turn's decided line is saved with the line itself, and a lost write is left to the outbox"
  - "fix(rooms): a room turn's line is still written when its owed day runs out"
---

### Fixed

- When DorkOS restarts while an agent is answering in a room, the room now says so: "DorkOS restarted while Ana was working here, so Ana couldn’t finish answering." Before, the room stayed silent. You will also see this line after an update that restarts DorkOS while an agent is mid-answer. If the agent had already answered, the room adds nothing. A room line that was due when DorkOS stopped, such as one saying an agent read a question and did not reply, now appears after the restart instead of being lost.
