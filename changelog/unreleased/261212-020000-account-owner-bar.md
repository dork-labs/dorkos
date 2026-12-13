---
covers:
  - 'feat(api): a capability can require the account owner with its own words; onboarding moves onto the mount (DOR-4978)'
  - 'fix(api): the welcome has an area line for agents (DOR-4978)'
  - 'feat(api): a capability can require the account owner with its own words; the onboarding welcome moves onto the mount (DOR-4978) (#5614)'
---

### Changed

- DorkBot's first-run welcome now goes through the same door as DorkOS's other actions. Nothing changes for you: the address, the answers and who may use it are the same. Only the person who owns this DorkOS can post it.
- In the API document, the welcome has a new operation name: `onboarding.createWelcome` is now `onboarding.post_welcome`. A generated client needs regenerating.
