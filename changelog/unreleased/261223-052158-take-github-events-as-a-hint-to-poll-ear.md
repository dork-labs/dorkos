---
covers:
  - 'feat(pr-watcher): take GitHub events as a hint to poll early (O12)'
  - "fix(pr-watcher): pace event hints by the poll's fastest pace and the watch's events (O12)"
  - "refactor(pr-watcher): the core's readTimes paces both the command and event hints (O12)"
---

### Added

- PR Watcher can wake a chat sooner when you subscribe it to GitHub events in Settings. Without them it keeps checking every few minutes, and each change still wakes the chat once.
