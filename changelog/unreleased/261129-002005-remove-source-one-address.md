---
covers:
  - 'feat(api): one address removes a marketplace source'
---

### Changed

- Removing a package source now has one address: `DELETE /api/marketplace/sources?name=<name>`. The old `DELETE /api/marketplace/sources/<name>` is gone and answers "not found". The app and the `dorkos marketplace remove` command already use the new one. If a script of yours removes sources, change that call.
