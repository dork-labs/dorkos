---
covers:
  - "feat(rooms): a busy agent's room message waits its turn as a saved run (DOR-5532)"
  - "fix(runs): the room's slots are rebuilt at boot for a run that had already started (DOR-5532)"
  - "fix(rooms): a waiting room message never ends in silence, and one behind the agent's own turn here never times out (DOR-5532)"
  - "fix(rooms): an answered run's ending leaves a newer waiting run's 👀 and held marks alone (DOR-5532)"
  - "fix(rooms): a sibling's saved pick no longer lets an excused agent past the response gate (DOR-5532)"
  - 'fix(rooms): an aside or a hand re-seat never takes over a member still working here (DOR-5532)'
  - "fix(rooms): a moved session's fresh chat at home keeps the agent's place (DOR-5532)"
  - 'fix(rooms): a wait that ran out behind a busy chat here says so, not that the agent worked in another chat (DOR-5532)'
  - 'fix(runs): every waiting room window that closes nudges the worker, not only the earliest (DOR-5532)'
---

### Changed

- When you message an agent in a room while it is busy, your message now waits its turn instead of being tried again and again. The agent answers it as soon as it is free, in the order the messages came in, and the room no longer posts "it will answer when it's free" or "send it again". The room only says something if the agent stays busy for too long. If many messages pile up while it waits, it answers the newest ones and still reads the rest. A message you send right after pressing Stop waits until the stopped turn has really ended, then gets its answer. (DOR-5532)

### Fixed

- A room message waiting for a busy agent is no longer lost if DorkOS restarts. The agent still answers it once it is free. (DOR-5532)
