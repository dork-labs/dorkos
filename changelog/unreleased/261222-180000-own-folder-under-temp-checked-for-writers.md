---
covers:
  - "feat(turn-power): an agent's own folder under a temp folder reads clean only where no one else could write (fewer asks)"
  - 'fix(turn-power): a search or wildcard over an own folder under temp is judged file by file (fewer asks)'
---

### Changed

- When an agent's working folder is inside a temp folder, a file there reads as the agent's own only when no one else could have put it there. A search or wildcard over that folder is judged the same way, file by file. Working folders under your home folder are unchanged.
