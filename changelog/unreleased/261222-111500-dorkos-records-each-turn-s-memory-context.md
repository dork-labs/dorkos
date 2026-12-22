---
covers:
  - "feat(audit): every turn's start records how many memory notes were stamped and how many edits waited"
---

### Changed

- The audit log now shows, for every turn, how many of the agent's memory notes came from a turn that read words DorkOS can't vouch for, and how many memory edits were waiting. It records numbers only, never the notes themselves.
