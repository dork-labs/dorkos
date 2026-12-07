---
covers:
  - 'feat(cloud-api): the hub assignment can ask a hub to sign everyone out'
  - 'fix(cloud-api): say what a hub does when only one sign-out field comes'
---

### Added

- `@dork-labs/cloud-api` can now carry a request from DorkOS Cloud asking your DorkOS in the cloud to sign everyone out. Its reply can list the kinds of keys you saved after the problem may have started, by kind and service only and never the key itself, so you know what to change. Nothing in the app acts on it yet, so nothing you see changes.
