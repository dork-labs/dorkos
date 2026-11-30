---
covers:
  - 'feat(rooms): a room seat moves to another account once its own is out, by the same rule as every agent'
---

### Changed

- Rooms no longer move an agent to another account early, when its account is nearly out of usage. An agent in a room now keeps its chat until its account is out, then moves once. Moving a running chat costs a summary, so it happens only when it has to.
- When the only account with room is your main sign-in, a room says so instead of using it. To let agents use it, go to Settings → Runtimes.
