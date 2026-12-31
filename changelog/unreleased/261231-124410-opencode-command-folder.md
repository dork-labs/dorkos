---
covers:
  - 'fix(opencode): confirm the shell folder before checking a command'
---

### Fixed

- OpenCode can now confirm where a command runs when the permission request arrives first. This prevents the app from blocking ordinary file changes because the folder was missing (DOR-3781).
