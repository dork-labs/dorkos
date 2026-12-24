---
covers:
  - "fix(chat): a /compact that can't start says why, not that the agent is busy"
---

### Fixed

- When `/compact` can't summarize a chat because its agent is paused, its account is out of usage, or the computer is too busy, DorkOS now says which, instead of saying the agent is busy.
