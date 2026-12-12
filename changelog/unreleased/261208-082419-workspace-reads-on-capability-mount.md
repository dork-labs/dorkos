---
covers:
  - 'feat(api): a workspace by id and the path lookup move onto the capability mount (DOR-4978)'
---

### Changed

- Reading one workspace, and finding the workspace a folder is in, now go through the same door as DorkOS's other reads. Nothing changes for you: the addresses, the answers and who may read them are the same.
- In the API document, finding the workspace a folder is in has a new operation name: `workspaces.getLookup` is now `workspaces.lookup`. A generated client needs regenerating.
