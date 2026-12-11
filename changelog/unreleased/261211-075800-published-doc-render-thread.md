---
covers:
  - 'chore(publishing): a published doc is prepared on its own thread, with a time limit (DOR-5686)'
---

### Changed

- Preparing a Markdown doc to publish no longer holds up the rest of DorkOS. A doc that takes more than about two seconds to prepare is refused with a plain message asking you to make it shorter or simpler.
