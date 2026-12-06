---
covers:
  - 'fix(marketplace): never install or offer a package this DorkOS is too old to run (DOR-4254)'
  - 'fix(marketplace): say why a package needs a newer DorkOS everywhere a person looks (DOR-4254)'
  - 'fix(marketplace): keep the detail page open for a too-new package, and word held updates in the CLI (DOR-4254)'
  - "refactor(marketplace): raise the DorkOS version refusal from the installer's errors (DOR-4254)"
---

### Fixed

- Marketplace no longer installs a package that needs a newer DorkOS. It says which version the package needs, before any Install button, approval card or password prompt. (DOR-4254)
- Update checks no longer offer a version your DorkOS can't run. The app, `dorkos update` and `dorkos marketplace outdated` say which DorkOS version that update needs. (DOR-4254)
