---
covers:
  - 'fix(chat): a message is not lost when every agent is busy'
---

### Fixed

- A message you type, or one chat sends another, is no longer lost when every agent on the computer is busy. It waits its turn for up to a day, even if DorkOS restarts.
- If no agent comes free in that time, your words go back into the chat's message box. An agent that sent a message is told once that it was not delivered, and which message it was.
- A chat waiting for a free agent now says so. Stopping it ends the wait.

### Changed

- When every agent is busy, your own messages go first. After that, whoever has waited longest is next.
