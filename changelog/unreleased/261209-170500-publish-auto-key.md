---
covers:
  - 'chore(publishing): a DorkOS signed in to DorkOS Cloud gets its DorkOS Publish key by itself (DOR-5683)'
---

### Added

- When your DorkOS is signed in to DorkOS Cloud, it gets its DorkOS Publish key on its own the first time an agent publishes a page, so you don't paste one. If that key stops working, DorkOS gets a new one once and tries again. A key you set yourself in Settings is always the one used, and DorkOS never replaces it.
