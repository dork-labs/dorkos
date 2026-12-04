---
covers:
  - 'fix(marketplace): one plugin update asks once, not twice (DOR-4987)'
  - "fix(marketplace): hold a carried pin to the approved package's bytes, and undo it on rollback (DOR-4987)"
  - "fix(marketplace): hold a carried pin to the approved package's bytes, and undo it on rollback (DOR-4987)"
---

### Changed

- Approve a plugin update once: a mini app you already allowed, like Flow's, keeps running on the new version you approved, instead of pausing and asking again in Activity. A mini app you never allowed, one whose files changed since you allowed it, or one that asks to reach more still waits for your OK (DOR-4987)
