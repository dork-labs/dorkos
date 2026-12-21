---
covers:
  - "feat(audit): DorkOS records what a turn's mark cost"
  - 'fix(audit): guard the answer listener, forget stale same-source reasons, blame only the mark'
  - "fix(audit): the lead's read of the mark cost record: unattended and marketplace cards, a real-gate test, a stricter census"
  - "fix(audit): export only what the mark record's callers use"
---

### Added

- The audit log now says what it cost when a turn read words DorkOS can't vouch for: each action DorkOS refused, and each card it asked you, with your answer. Each line points to the reads that caused it. Nothing about when DorkOS asks changes.
