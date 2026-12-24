---
covers:
  - 'feat(api): which Claude accounts work in which projects moves onto the capability mount (DOR-4978)'
  - 'fix(api): a confirmed account-rule widening writes only the roots its sheet showed (DOR-4978)'
---

### Changed

- Saving which Claude accounts a project may use now says "One of those Claude accounts doesn’t exist." when the list names an account that isn’t there. The API sends the missing ids in a separate `unknown` field.
