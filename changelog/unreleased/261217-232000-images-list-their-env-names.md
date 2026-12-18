---
covers:
  - 'feat(server): images ship the list of env names they read (DOR-5718)'
  - 'fix(server): env descriptions use current words; knip and shared-export notes (DOR-5718)'
  - 'fix(server): decisions env docs live in the decisions folder; image baseline lists env-names.json (DOR-5718)'
---

### Added

- The DorkOS and DorkOS Community Docker images now include `env-names.json`, a list of every setting they read, with what each does. Compare your settings with it to catch a mistyped name. It never holds a value.
