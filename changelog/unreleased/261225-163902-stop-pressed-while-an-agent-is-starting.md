---
covers:
  - 'fix(chat): Stop pressed while an agent is starting now stops it'
  - 'refactor(chat): one shared ending for a turn stopped before it started'
  - 'fix(chat): a stopped start frees the chat only once its agent finished closing'
  - "fix(chat): a Stop from the web answers for a starting turn as the app's does"
---

### Fixed

- Press Stop while your agent is still starting, and it stops. Before, the message went to the agent anyway. Your message stays in the chat, marked as stopped.
- When this computer's disk is too full to save the start of a turn, the chat now says your message didn't reach your agent. Your message stays in the chat, and you can send the next one right away.
