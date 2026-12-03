---
covers:
  - 'fix(marketplace): an install record counts only if DorkOS anchored it (DOR-4015)'
---

### Fixed

- "Allow all" for a plugin's mini apps now trusts only the install record DorkOS itself wrote. A plugin installed before this update may ask about each mini app on its own until its next update.
