---
covers:
  - "fix(server): pin the order of a turn's context blocks and drop git status outside a repo (DOR-5656)"
---

### Fixed

- Agents working in a folder that isn't a git repo no longer get a "not a git repo" note at the top of every message.
- The order of the notes at the top of an agent's message is now checked by a test, so it won't change without notice.
