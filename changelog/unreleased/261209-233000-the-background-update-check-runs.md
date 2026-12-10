---
covers:
  - 'feat(marketplace): the background update check runs, now that its Inbox card has shipped (DOR-3069, DOR-3829)'
---

### Added

- DorkOS checks your installed packages for updates in the background, every few hours. A security fix sends you a notification; other new versions add one row to Activity (DOR-3069, DOR-3829).
- A security fix on offer is a card in your Inbox, with Update… and Skip this version. Marketplace counts the packages with an update, and Settings → Notifications → Update notices chooses what you hear about (DOR-3069, DOR-3829).
