---
covers:
  - 'feat(cloud-api): a linked machine can ask DorkOS Cloud for its DorkOS Publish key (DOR-5683)'
---

### Added

- `@dork-labs/cloud-api` describes how a DorkOS signed in to DorkOS Cloud gets the key it publishes pages with, so you won't need to paste one. Each computer gets its own key, and asking again replaces it. Nothing in the app uses it yet, so nothing you see changes.
