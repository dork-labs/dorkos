---
covers:
  - 'feat(api): a capability can be gated on an experiment flag; the docs reads move onto the mount (DOR-4978)'
---

### Changed

- The two reads behind wiki links in Docs now go through the same door as DorkOS's other actions. Nothing changes for you: the addresses and the answers are the same, and while the Docs experiment is off both still answer "not found".
- In the API document, `documents.getIndex` is now `documents.list_docs`, and the docs reads are listed under Documents instead of Docs. A generated client needs regenerating.
