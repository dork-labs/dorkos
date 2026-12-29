---
covers:
  - 'fix(operating-skills): agents know a commit or push does not wait in line'
---

### Fixed

- Agents are no longer told that `git commit` and `git push` wait in the computer's line for heavy jobs. They start right away.
