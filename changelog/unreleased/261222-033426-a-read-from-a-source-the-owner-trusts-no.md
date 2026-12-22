---
covers:
  - 'feat(turn-power): a read from a source the owner trusts no longer marks the turn (fewer asks 4a)'
  - "fix(turn-power): a chat's read history stays bounded and carries compactly (fewer asks 4a)"
---

### Added

- DorkOS can keep a list of sources you trust, such as one connected account or one host. When an agent you made reads from one, it doesn't count as outside text, so the agent asks you less. The list starts empty, only you can change it, and each change has an Undo.
