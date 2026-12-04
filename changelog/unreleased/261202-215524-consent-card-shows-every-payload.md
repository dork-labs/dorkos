---
covers:
  - 'fix(telemetry): the consent card shows every payload it turns on, and private package names leave hashed (DOR-4993)'
---

### Fixed

- See exactly what you agree to share. The "Share anonymous usage data?" card and the Privacy & Data settings tab now show an example of all three things a yes turns on: the daily ping, package installs and feature use. Before, they showed only the daily ping (DOR-4993).

### Changed

- Private package names are no longer sent as written. When install counts are on, a package from outside the public marketplaces DorkOS ships with, or one installed from a direct link, now reports a one-way hash in place of its names (DOR-4993).
