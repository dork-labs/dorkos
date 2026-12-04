---
covers:
  - 'fix(marketplace): never install or offer a package this DorkOS is too old to run (DOR-4254)'
  - "refactor(marketplace): raise the DorkOS version refusal from the installer's errors (DOR-4254)"
---

### Fixed

- Marketplace no longer installs a package that needs a newer DorkOS. It says which version the package needs, and an agent's install stops before an approval card appears. (DOR-4254)
- Update checks no longer offer a version your DorkOS can't run. They say which DorkOS version the update needs. (DOR-4254)
