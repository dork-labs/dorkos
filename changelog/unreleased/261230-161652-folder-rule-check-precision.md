---
covers:
  - 'fix(claude-code): match folder rules against the command, not only the tool'
---

### Fixed

- Stop asking about plain commands like `git show` just because the folder has an unapproved permission rule about something else, such as `npm view`
