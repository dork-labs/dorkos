---
covers:
  - 'feat(rooms): a room turn cut by a restart carries on, built by its room (DOR-5537)'
  - 'fix(rooms): a waiting message keeps its held sign after a restart, from its saved run'
  - 'fix(rooms): a room turn that already answered is never carried on after a restart (DOR-5537)'
  - 'refactor(server): heartbeats, Direct chats and page delivery read the run record, and two constants move to shared (DOR-5233, T17a)'
  - 'refactor(server): the two run listeners act once per attempt, and boot refuses to wire them without the run record (DOR-5233, T17a)'
---

### Changed

- When DorkOS restarts while an agent is answering in a room, the agent now carries on with that answer once DorkOS is back, with Claude Code and Codex. It first checks what it had already done. If it had already answered in the room before the restart, it does not carry on: it never answers twice, and the room adds nothing. With other runtimes, or when the answer could not carry on, the room says DorkOS restarted, as before. After a restart, the 👀 on your message and the "waiting" note come back for any message an agent still owes an answer.
