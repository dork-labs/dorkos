---
covers:
  - 'feat(extensions): PR Watcher wakes a chat when a pull request changes (DOR-5172)'
  - 'refactor(extensions): removal owns the app event routes port, so it never imports connectors (DOR-5311)'
  - "fix(connectors): routed subscriptions keep their own row, can't lose their route, and are checked at delivery (DOR-5311)"
---

### Added

- PR Watcher, a mini app that ships with DorkOS, turned off until you turn it on in Settings. An agent asks it to watch a GitHub pull request, then stops. The chat wakes once for each change: merged, closed, checks failed or passed, a review, a comment. It reads GitHub through your GitHub connection, so connect GitHub and allow PR Watcher to read it first.
