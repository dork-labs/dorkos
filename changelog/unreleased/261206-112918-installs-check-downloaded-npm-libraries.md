---
covers:
  - 'feat(marketplace): installs check downloaded npm libraries for known vulnerabilities and warn (DOR-2395)'
  - 'fix(marketplace): keep "couldn''t check" off the installed record (DOR-2395)'
  - 'fix(marketplace): review round 1 on the npm audit check (DOR-2395)'
  - 'fix(marketplace): designer review on the npm audit warning (DOR-2395)'
  - 'fix(marketplace): designer round 2 on the npm audit notices (DOR-2395)'
---

### Added

- When a Marketplace install or update downloads npm libraries, DorkOS now checks them for known security problems with npm's own audit. The install's notice says how many libraries have problems, and the package's row in Installed names the most serious ones and keeps showing them until it is reinstalled. It never stops the install. If the check can't run (offline, for example), the notice says "Couldn't check this package's libraries for known problems." (DOR-2395)

### Changed

- Warning notices across DorkOS now show their warning icon in amber, so they stand apart from successes at a glance (DOR-2395)
