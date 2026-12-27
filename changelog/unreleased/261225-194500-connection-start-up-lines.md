---
covers:
  - 'fix(connectors): connection start-up lines log the kind of error, and a pasted key is tidied'
  - 'fix(connectors): access level lines log the kind of error'
---

### Fixed

- The log lines DorkOS writes when it checks your connections name the kind of error
- Spaces and line breaks around a connection key are removed when you save it, and a key with a line break or other control character inside it is refused
