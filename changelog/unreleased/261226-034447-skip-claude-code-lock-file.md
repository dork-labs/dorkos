---
covers:
  - 'fix(server): leave the lock file Claude Code writes out of the folder setup lines'
---

### Fixed

- Activity no longer says an agent's folder setup changed when Claude Code only updated its own lock file, `.claude/scheduled_tasks.lock`. Changes to that one file are no longer listed. A link or a folder in its place still is.
