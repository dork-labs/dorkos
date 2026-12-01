---
covers:
  - 'feat(runs): beats, spin-offs and agent messages pick their account by the one rule, and keep off your main sign-in'
  - 'feat(settings): a switch in Settings → Runtimes lets agents use your main sign-in'
  - 'refactor(runs): the account preview is read-only, and one filter decides who may be picked'
---

### Changed

- When the account an agent uses runs out, a new chat it starts (a check-in, a chat it spins off, or a message to another agent) now starts on another of your accounts with room. Your main sign-in is kept for your own work. If it is the only account with room, the agent says so instead of using it. To let agents use it, turn on "Let agents use your main sign-in" in Settings → Runtimes.
- A check-in with no account to run on is skipped, and says why once until an account has room again, not on every check-in.
