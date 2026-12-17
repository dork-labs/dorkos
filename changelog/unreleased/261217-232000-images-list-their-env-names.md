---
covers:
  - 'feat(server): images ship the list of env names they read (DOR-5718)'
---

### Added

- The DorkOS and DorkOS Community Docker images now include `env-names.json`, a list of every setting they read, with what each does. Compare your settings with it to catch a mistyped name. It never holds a value.
