---
covers:
  - 'fix(sessions): a turn carried on after a restart keeps its permissions'
---

### Fixed

- When DorkOS picks up an agent's work by itself, such as after a restart or after you answer a card, the agent keeps the permissions it had before, instead of asking about nearly everything
