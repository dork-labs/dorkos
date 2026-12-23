---
covers:
  - "feat(api): a capability can answer its hand route's own refusals; six routes move onto the mount (DOR-4978)"
  - "feat(api): a capability can answer its hand route's own refusals; six routes move onto the mount (DOR-4978)"
---

### Changed

- In the API document, two actions have new names: `feedback.getMine` is now `feedback.list_mine`, and `tunnel.delete` is now `tunnel.close_tunnel`. Their addresses and answers are the same. If you generated a client from the API document, generate it again.
