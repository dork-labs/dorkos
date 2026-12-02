---
covers:
  - 'feat(api): canvas documents move onto the capability mount'
---

### Changed

- Reading a canvas document now goes through the same door as DorkOS's other actions: its events, one event's receipt, its routes, its waiting work and its file saves. Each caller gets the same answer as before, and an agent still reads only its own documents.
- The API document now lists these reads with their own names, so a program can call them by name.
