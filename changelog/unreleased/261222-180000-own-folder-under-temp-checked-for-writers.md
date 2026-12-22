---
covers:
  - "feat(turn-power): an agent's own folder under a temp folder reads clean only where no one else could write (fewer asks)"
---

### Changed

- When an agent's working folder is inside a temp folder, reading a file there no longer counts as outside text only if no one else could have put that file there. A file that another user could have written, or that is a second name for a file from elsewhere, now counts as outside text. Working folders under your home folder are unchanged.
