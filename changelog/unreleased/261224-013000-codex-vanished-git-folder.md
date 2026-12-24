---
covers:
  - 'fix(codex): a .git folder that vanishes mid-check no longer fails the turn'
  - 'fix(codex): a .git commondir that vanishes mid-check no longer fails the turn'
---

### Fixed

- A Codex chat sometimes failed to start with "no such file or directory". It happened when a Git folder near the project appeared and vanished a moment later, often in a shared temp folder. Now Codex skips a folder that is already gone and starts the turn.
