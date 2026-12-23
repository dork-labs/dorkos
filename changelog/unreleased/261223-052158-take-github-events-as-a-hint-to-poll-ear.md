---
covers:
  - 'feat(pr-watcher): take GitHub events as a hint to poll early (O12)'
---

### Added

- PR Watcher can wake a chat sooner when you subscribe it to GitHub events in Settings. Without them it keeps checking every few minutes, and each change still wakes the chat once.
