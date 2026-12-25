---
covers:
  - 'feat(api): the Agent browser’s controls move onto the capability mount, behind the same bar'
  - 'fix(api): a failed Agent browser control never logs a page address'
  - "fix(connectors): a failed notification request never logs the service's own words"
---

### Changed

- API: the Agent browser’s controls (open, choose a tab, go to a page, take over, pause, resume, sign in, hand back, disconnect, forget sign-ins) keep their paths and answers. Their operation ids now start with `local-browser.`.
