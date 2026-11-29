---
covers:
  - 'feat(api): the DorkOS account reads move onto the capability mount (DOR-4978)'
  - "fix(api): the owner-bar test keeps the credits read, and the changelog says the moved reads' 400s drop the field list (DOR-4978)"
---

### Changed

- Six reads about your DorkOS account now come from the same place as DorkOS's other reads: whether this computer is linked, the plan, usage, the plan suggestion, what you can buy, and whether a space's web address is free. Their addresses and answers are the same, and so is who may read them. Five of them were missing from the API document before.
- In the API document, two of these reads have new operation names: `cloud.getStatus` is now `cloud.link_summary` and `cloud.getOffers` is now `cloud.offers`. A generated client needs regenerating.
- When the usage read is asked for an unknown grouping, or the web-address check is given an address that isn't valid, the answer is still a 400 with the same code and sentence. It no longer lists each problem field by field, because the new home for these reads can't send that list beside a fixed sentence yet.
