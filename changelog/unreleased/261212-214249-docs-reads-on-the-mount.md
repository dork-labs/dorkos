---
covers:
  - 'feat(api): a capability can be gated on an experiment flag; the docs reads move onto the mount (DOR-4978)'
  - 'refactor(api): the docs doors take their reads through a port, so docs/doors imports no computer-side code (DOR-4978)'
  - "fix(api): the docs reads ride the Files line of an agent's DorkOS areas (DOR-4978)"
  - 'fix(api): a permission request finds no capability whose experiment is off (DOR-4978)'
  - 'fix(api): the docs doors import CapabilityHttpError from where it is declared (DOR-4978)'
  - 'fix(api): the welcome has an area line for agents (DOR-4978)'
  - 'feat(api): a capability can require the account owner with its own words; onboarding moves onto the mount (DOR-4978)'
  - 'feat(api): a capability can require the caller at this computer; the load gate and shell check move onto the mount (DOR-4978)'
---

### Changed

- The two reads behind wiki links in Docs now go through the same door as DorkOS's other actions. Nothing changes for you: the addresses and the answers are the same, and while the Docs experiment is off both still answer "not found".
- In the API document, `documents.getIndex` is now `documents.list_docs`, and the docs reads are listed under Documents instead of Docs. A generated client needs regenerating.
