---
covers:
  - 'feat(api): four screen reads move onto the capability mount (DOR-4978)'
  - 'fix(api): the LAN-access read loads its controller only when it runs, and its client call passes its options (DOR-4978)'
---

### Changed

- Four reads the app's screens use now come from the same place as DorkOS's other reads: the Inbox, the list of mini apps, the mini apps waiting to be allowed together, and whether network access is on. Their addresses and answers are the same, and so is who may read them. The network access read was missing from the API document before.
- In the API document, the read of mini apps waiting together has a new operation name: `extensions.listApprovalSets` is now `extensions.list_approval_sets`. A generated client needs regenerating.
