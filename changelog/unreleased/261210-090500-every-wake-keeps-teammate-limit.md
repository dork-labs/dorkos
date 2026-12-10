---
covers:
  - "fix(turn-power): every wake DorkOS starts keeps a teammate's limit, not only background wakes"
  - "fix(turn-power): the advisor's own account move keeps a teammate's limit too"
  - "fix(turn-power): a wake reads the chat's latest turn, not any id's teammate"
---

### Fixed

- A chat a teammate's work started now keeps that teammate's limits when DorkOS picks it up on its own: after an approval is answered, after a sign-in, after a restart, when an account's limit resets, or when DorkOS moves the chat to another account itself. Before, those turns ran at your full level.
