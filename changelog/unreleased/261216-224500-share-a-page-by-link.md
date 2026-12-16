---
covers:
  - 'feat(publishing): share a page by link, update shared pages, and see who opened each page'
  - 'fix(publishing): the link share route is /shared-link, and the route census knows both new routes'
  - "fix(publishing): hold a shared page's update from outside words and the remote MCP, and keep the list from agents"
  - 'fix(publishing): the API docs carry the two new routes, and linkNotAvailable stays module-private'
  - "fix(publishing): the open log answers a person only (Security's Should on #5769)"
  - "fix(publishing): a network sign-in can't share a page by link, and the route censuses know page.share_link"
---

### Added

- Published pages shows each page's list, its versions, and who opened it. Someone who used the link or the password is never named.

### Changed

- You can update a page you've shared. Everyone who can open it sees the new version, unless you pinned one.
- Taking a page down now says that its open history is cleared too.
