---
covers:
  - "fix(audit): record an error's code when an action fails"
---

### Changed

- When an action fails, the audit log now records the error's code, or its type when it has no code. The caller still gets the full message.
