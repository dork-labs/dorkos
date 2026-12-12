---
covers:
  - 'perf(server): two startup checks stop reading every stored event and all saved turn text (DOR-5687)'
  - 'perf(server): the turn-context sweep pages through bodies instead of adding an index (DOR-5687)'
  - 'perf(server): the open-ask read at boot is one query, checked against the old scan (DOR-5687)'
---

### Changed

- DorkOS starts faster after an update on big installs. Two startup checks no longer read your whole history first, and clearing old turn text now happens after DorkOS opens.
