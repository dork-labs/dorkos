---
covers:
  - "feat(api): one package's detail and forking a Shape move onto the capability mount"
---

### Changed

- Reading one marketplace package (`GET /api/marketplace/packages/{name}`) and forking a Shape (`POST /api/shapes/{name}/fork`) go through the same door as DorkOS's other actions. The addresses and their answers stay the same. Two things are new: each call by an agent is recorded in Activity, and an agent whose access was revoked can no longer fork a Shape.
