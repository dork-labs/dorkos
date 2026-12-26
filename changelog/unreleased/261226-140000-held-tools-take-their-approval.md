---
covers:
  - 'fix(approvals): a tool that asked for your OK takes that OK when it retries'
---

### Fixed

- When you say yes after an agent has stopped waiting, such as after DorkOS restarts, the agent can now use that yes to post in a room or change a canvas. Before, it always had to ask you again. If someone posted in the room while it waited, it may still ask once more.
