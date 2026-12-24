---
covers:
  - "feat(api): a marketplace precheck answers the marketplace-off 503 on both doors; a source's Check now moves onto the capability mount (DOR-4978)"
---

### Changed

- Checking a package source now (`POST /api/marketplace/sources/refreshes`) goes through the same door as DorkOS's other actions. The address, its operation name and its answers stay the same. The app, the terminal and agents can still call it. Two things are new: each call by an agent is recorded in Activity, and an agent whose access was revoked is now refused.
- While the marketplace is off, calling any marketplace action through `POST /api/capabilities/{id}/invoke` now gives the same 503 and sentence its address gives, not a general error.
