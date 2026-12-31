---
covers:
  - 'feat(space): a host can find an account by its membership'
---

### Added

- If you host spaces, `POST /api/v1/host/accounts/lookup` also takes `{ communityId, memberId }`, so you can find an account when all you know is its membership. It needs `accounts:close`, and every answered lookup is logged
