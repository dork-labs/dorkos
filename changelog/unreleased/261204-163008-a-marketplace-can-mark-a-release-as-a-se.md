---
covers:
  - 'feat(marketplace): a marketplace can mark a release as a security fix, and the update check says when an update reaches one (DOR-3069)'
  - "fix(marketplace): a security fix's summary is outsider text: capped at 200 characters, made plain, and reading it marks an agent's turn (DOR-3069)"
---

### Added

- Marketplace authors can mark a release as a security fix in `dorkos.json`, and the update check says when an update includes one, even a release it skips past (DOR-3069).
