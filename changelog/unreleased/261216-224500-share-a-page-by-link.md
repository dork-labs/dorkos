---
covers:
  - 'feat(publishing): share a page by link, update shared pages, and see who opened each page'
  - 'fix(publishing): the link share route is /shared-link, and the route census knows both new routes'
---

### Added

- Published pages shows each page's list, its versions, and who opened it. Someone who used the link or the password is never named.
- Share has a "Share by link" option for later. DorkOS Publish doesn't allow it yet, so trying it says so and turns the option off.

### Changed

- You can update a page you've shared. Everyone who can open it sees the new version, unless you pinned one.
- Taking a page down now says that its open history is cleared too.
