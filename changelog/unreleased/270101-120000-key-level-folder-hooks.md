---
covers:
  - "fix(claude-code): follow a key's level in folders with hooks"
---

### Changed

- With a key set to Act, agents ask a person before they change files in a folder that has hooks or local tool servers. If nobody answers, the change isn't made. A script that uses an Act key in one of these folders may stop and wait there.
