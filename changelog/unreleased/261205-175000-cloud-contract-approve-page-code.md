---
covers:
  - 'feat(cloud-api): one request code and one approve-page address for every side (DOR-4759)'
---

### Added

- `@dork-labs/cloud-api` now holds the pieces the page you approve on shares with your hub and your computer. That means where the page lives, how your hub tells the page who opened it, and the short request code you compare on both screens. All three now work it out the same way, so the codes can't stop matching. Nothing in the app uses these yet, so nothing you see changes (DOR-4759).
