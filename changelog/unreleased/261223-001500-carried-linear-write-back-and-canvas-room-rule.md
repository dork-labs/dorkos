---
covers:
  - 'feat(turn-power): a Linear write back passes across one carried hold, and canvas reads follow the room rule (fewer asks W3)'
  - 'refactor(turn-power): reach the spin-off note and the canvas marking through existing seams'
  - 'fix(turn-power): canvas files are judged where they are read, and writer sources follow the room-post rule'
  - 'fix(canvas): a name starting with ~ but not ~/ is resolved against its tree'
  - "fix(canvas): a reader's own doc reads clean only while every version is its own clean write"
---

### Changed

- An agent that another agent messaged can now write back to Linear without asking, when you let agents write back to that Linear account and both chats read only that account. Anything else either of them read still asks.
- When an agent reads the canvas of a room where everyone is your team, it no longer counts as outside text just for that. It counts only for what the chats that wrote it read. A web page, an app's screen, or a file from a temp folder, Downloads or a room's attachments still counts. Rooms with anyone else in them work as before.
