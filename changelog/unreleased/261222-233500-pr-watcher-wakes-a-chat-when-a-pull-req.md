---
covers:
  - 'feat(extensions): PR Watcher wakes a chat when a pull request changes (DOR-5172)'
  - "feat(extensions): mini apps declare and receive a connection's events, API and isolation half (DOR-5311, O5)"
---

### Added

- PR Watcher, a mini app that ships with DorkOS, turned off until you turn it on in Settings. An agent asks it to watch a GitHub pull request, then stops. The chat wakes once for each change: merged, closed, checks failed or passed, a review, a comment. It reads GitHub through your GitHub connection, so connect GitHub and allow PR Watcher to read it first.
