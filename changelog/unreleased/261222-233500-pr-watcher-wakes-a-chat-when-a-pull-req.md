---
covers:
  - 'feat(extensions): PR Watcher wakes a chat when a pull request changes (DOR-5172)'
  - 'fix(extensions): list pr-watch in the outbound census; drop two test-only exports (DOR-5172)'
---

### Added

- PR Watcher, a mini app that ships with DorkOS, turned off until you turn it on in Settings. An agent asks it to watch a GitHub pull request, then stops. The chat wakes once for each change: merged, closed, checks failed or passed, a review, a comment. It reads GitHub through your GitHub connection, so connect GitHub and allow PR Watcher to read it first.
