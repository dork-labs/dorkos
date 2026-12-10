---
covers:
  - 'fix(marketplace): a project reached through a symlink is the folder being removed; say "for all agents" (DOR-3539 follow-ups)'
---

### Fixed

- Removing a plugin from a project you opened through a symlinked folder now clears that copy's approval too, instead of leaving it behind.
- Install and update cards now say "for all agents", the same words the Marketplace uses, instead of "installed globally".
