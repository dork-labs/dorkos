---
covers:
  - "feat(wakes): a scheduled run's chat and an agent-to-agent chat can be woken by a watch they asked for (DOR-5312)"
  - "feat(wakes): a wake into a scheduled run's chat is held to the schedule's own mode too (DOR-5312)"
  - "feat(wakes): a watch a beat's chat holds keeps its fires for the next beat (DOR-5171)"
  - 'feat(heartbeats): a beat reads the watches its chat holds, once, as outside words (DOR-5171)'
  - "fix(heartbeats): a beat's watch items go only to the agent that asked, and end with the watch (DOR-5171)"
  - 'fix(heartbeats): a watch stopped while its beat waits never reaches the beat (DOR-5171)'
  - "fix(wakes): a beat's chat no beat record names drops its fire, recorded (DOR-5171)"
  - "fix(wakes): a scheduled run's chat whose schedule mode can't be read wakes read only (DOR-5312)"
  - "fix(heartbeats): a beat's turn names its origin at the start call again (DOR-5171)"
---

### Added

- A scheduled run's chat, and a chat between two agents, can now ask a mini app to watch something and be woken when it changes. Nobody is watching these chats, so a wake there never acts on its own: anything that needs a yes waits for you in your inbox.
- An agent's heartbeat can ask a mini app to watch something too. What the app hears never starts a beat: it waits, and the agent reads it once at its next check, marked as words from outside.

### Changed

- When an agent asks you to approve stopping a watch, the card names the watch by its label, and names nothing for a watch that isn't that agent's own chat's.
