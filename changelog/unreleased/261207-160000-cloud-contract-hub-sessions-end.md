---
covers:
  - 'feat(cloud-api): the hub assignment can ask a hub to sign everyone out'
---

### Added

- `@dork-labs/cloud-api` can now carry a request from DorkOS Cloud for your DorkOS in the cloud to sign everyone out and re-link its computers. Its reply can list what kinds of keys you saved since, by kind and service only and never the key itself, so you know what to change. Nothing in the app acts on it yet, so nothing you see changes.
