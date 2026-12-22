---
covers:
  - "feat(turn-power): only a background task's own output file reads as clean in the temp folder (fewer asks 5d-3)"
  - 'fix(turn-power): a task output file reads clean only if no one else could have put it there (fewer asks 5d-3)'
---

### Changed

- When an agent in Claude Code reads the output of a background task it ran, that still doesn't count as outside text. Other files in the same temp folder, such as scratch files, now count as outside text like the rest of the temp folder, because anyone can put a file there.
