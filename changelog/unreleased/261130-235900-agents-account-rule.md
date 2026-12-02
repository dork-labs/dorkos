---
covers:
  - 'feat(runs): beats, spin-offs and agent messages pick their account by the one rule, and keep off your main sign-in'
  - 'feat(settings): a switch in Settings → Runtimes lets agents use your main sign-in'
  - 'fix(runs): an automatic account move never lands on anything that bills'
  - 'refactor(runs): the account preview is read-only, and one filter decides who may be picked'
  - 'fix(runs): an automatic account move never lands on anything that bills'
  - 'fix(runs): the account filter judges the main sign-in and credits by folder'
  - "fix(runs): the account preview reads the run record's clock, so its wait time matches admission's"
---

### Changed

- When the account an agent uses runs out, a new chat it starts (a check-in, a chat it spins off, or a message to another agent) now starts on another of your accounts with room. Your main sign-in is kept for your own work. If it is the only account with room, the agent says so instead of using it. To let agents use it, turn on "Let agents move onto your main sign-in" in Settings → Runtimes.
- A check-in with no account to run on is skipped, and says why once until an account has room again, not on every check-in.
- An agent is never moved on its own onto an account that bills per use. When DorkOS runs with an API key, agents stay on the account they were going to use.
