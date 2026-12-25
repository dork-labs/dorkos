---
covers:
  - "feat(api): one package's detail and forking a Shape move onto the capability mount"
---

### Changed

- Forking a Shape (`POST /api/shapes/{name}/fork`) goes through the same door as DorkOS's other actions. The address and its answers stay the same. Two things are new: each fork by an agent is recorded in Activity, and an agent whose access was revoked is now refused.
