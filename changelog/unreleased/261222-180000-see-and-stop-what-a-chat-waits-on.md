---
covers:
  - 'feat(wakes): see and stop what a chat waits on (DOR-3563)'
---

### Added

- When a chat asks a mini app to watch something and wake it later, the chat now says so. A line above the message box shows what it waits on and until when. Tap it to see the list, and press **Stop waiting** on any one.
- A wake shows in the chat as "Wake from" the app that sent it. If it arrives while the agent is busy, it waits in line and says so, and you can remove it like any queued message.
- When a watch ends, the chat leaves a short note saying why: it ran out of time, you stopped it, or the app stopped or was removed.
- Agents can list and stop their own chat's watches, and so can you from the command line and the API.
