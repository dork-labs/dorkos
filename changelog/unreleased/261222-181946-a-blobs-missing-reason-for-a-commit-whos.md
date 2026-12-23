---
covers:
  - 'feat(cloud-api): a blobs_missing reason for a commit whose files were never sent (DOR-5672)'
---

### Added

- The Cloud contract names a new refusal for publishing a page before all of its files were sent, so the app can say what to do next: send the rest, then try again (DOR-5672)
