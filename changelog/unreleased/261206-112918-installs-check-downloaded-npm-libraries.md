---
covers:
  - 'feat(marketplace): installs check downloaded npm libraries for known vulnerabilities and warn (DOR-2395)'
  - 'fix(marketplace): keep "couldn''t check" off the installed record (DOR-2395)'
  - 'fix(marketplace): review round 1 on the npm audit check (DOR-2395)'
  - 'fix(marketplace): designer review on the npm audit warning (DOR-2395)'
---

### Added

- When a Marketplace install or update downloads npm libraries, DorkOS now checks them for known security problems with npm's own audit. It counts what it finds by severity and names the critical and high ones in the result, and the package's Installed entry keeps showing the note until it is reinstalled. It never stops the install. If the check can't run (offline, for example), the result says "Couldn't check this package's libraries for known problems." (DOR-2395)
