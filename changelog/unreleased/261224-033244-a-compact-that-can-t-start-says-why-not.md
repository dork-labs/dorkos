---
covers:
  - "fix(chat): a /compact that can't start says why, not that the agent is busy"
  - "refactor(routes): a /compact's own refusal goes out only when its run was taken back"
  - "refactor(turn-port): launchCommandIntent's ceiling is required"
  - "refactor(runs): the task stop's lookups fold into existing modules after the main merge"
  - 'refactor(turn-port): a /compact runs under the ceiling the computer face worked out'
  - 'refactor(mesh): the pause hold returns to the W9 base; C17 moves it'
  - "refactor(routes): a /compact that waits on a paused agent, an out account or a full computer gets that reason's refusal"
  - "refactor(session): a /compact's usage meter names the port's run"
  - "refactor(runs): the chat stop and the relay's stop and answer have no pre-wiring runtime fallback"
  - 'refactor(runtime-seam): the pause hold and empty-turn report leave a forwarding runtime unwrapped'
  - 'refactor(runs): a task stop goes through the turn port to the run that started the task'
  - 'refactor(routes): a /compact with no turn port is refused as still starting (Security S2)'
---

### Fixed

- When `/compact` can't summarize a chat because its agent is paused, its account is out of usage, or the computer is too busy, DorkOS now says which, instead of saying the agent is busy.
