---
covers:
  - 'fix(harness): offer a dev link only for a package you are developing (DOR-3448)'
---

### Fixed

- When a package's hooks can't be approved, DorkOS now says to install it through DorkOS, and offers linking its folder only if it's a package you're developing. This covers `dorkos harness sync`, the sync status and the Activity line. And when `--allow-hooks` refuses a package, it now names it in "Run it again without …", so it can't be read as the other packages (DOR-3448).
