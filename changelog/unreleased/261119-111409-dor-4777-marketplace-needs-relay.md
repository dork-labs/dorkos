---
covers:
  - 'fix(marketplace): with Relay off, marketplace commands say why instead of blaming an older DorkOS (DOR-4777)'
---

### Fixed

- With agent messaging (Relay) turned off, `dorkos install`, `dorkos update` and the other marketplace commands (uninstall, list and the rest) now say the marketplace needs it and how to turn it back on. Before, they showed a bare "Not found" or claimed DorkOS was older than the command (DOR-4777)
- When the marketplace fails to start for another reason, those commands now say so and point you to the DorkOS log, instead of claiming DorkOS is older than the command (DOR-4777)
