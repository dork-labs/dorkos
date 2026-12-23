---
covers:
  - "feat(api): this install's feedback reports move onto the capability mount (DOR-4978)"
  - "feat(api): a person's own feedback reports move onto the capability mount (DOR-4978)"
  - "fix(api): the feedback reports read may skip the feedback group's catch-all (DOR-4978)"
  - 'refactor(capabilities): runningServicesOf moves to its own module, so the registry stays under 500 lines (DOR-4978)'
---

### Changed

- The list of feedback reports you sent now goes through the same door as DorkOS's other reads. The address, the answers and who may read it stay the same.
- In the API document, `feedback.getMine` is now `feedback.list_mine`. A generated client needs regenerating.
