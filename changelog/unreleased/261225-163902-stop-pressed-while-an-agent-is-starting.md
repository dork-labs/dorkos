---
covers:
  - 'fix(chat): Stop pressed while an agent is starting now stops it'
  - 'refactor(chat): one shared ending for a turn stopped before it started'
  - 'fix(chat): a stopped start frees the chat only once its agent finished closing'
  - "fix(chat): a Stop from the web answers for a starting turn as the app's does"
  - 'fix(chat): a turn stopped before it started keeps its notes and counts as no turn'
  - "fix(chat): a Stop on a room's turn before its words go out answers that it stopped"
  - "refactor(chat): keep the Stop helper beside the dispatcher's other runtime calls"
---

### Fixed

- Press Stop while your agent is still starting, and it stops. Before, the message went to the agent anyway. Your message stays in the chat, marked as stopped, and a note you added with Add context goes with your next one.
- When this computer's disk is too full to save the start of a turn, the chat now says your message didn't reach your agent. Your message stays in the chat, and you can send the next one right away.
