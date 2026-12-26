---
covers:
  - 'feat(cli): record settings resets made with dorkos config'
---

### Added

- Resetting your settings from the command line now leaves a record. `dorkos config reset` and `dorkos init` show up in Activity and the audit log, with the names of the settings that changed and whether an agent or a terminal ran the command. Changes made with `dorkos config set` are in the audit log too.
