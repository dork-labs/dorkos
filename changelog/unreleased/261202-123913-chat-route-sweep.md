---
covers:
  - 'fix(server): chat route sweep follow-ups from #4974'
  - 'fix(server): a refused chat route change leaves its channel off'
---

### Fixed

- Changing an existing chat route can no longer change which connection it belongs to, or what kind of chat it is.
- When an agent asks to widen a chat route, your card now names the route's agent and chat.
- A chat route that changes while its room channel is being set up, or before the channel is turned off, is no longer changed further.
