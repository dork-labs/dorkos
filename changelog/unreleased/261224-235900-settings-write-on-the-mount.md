---
covers:
  - 'feat(api): saving settings moves onto the capability mount (DOR-4978)'
  - 'fix(api): a person-only setting is refused when the caller checks are missing'
---

### Changed

- Saving settings now goes through the same door as DorkOS's other actions. Nothing changes in Settings: an ordinary setting saves at once, a setting only a person may change is still refused for anyone else, and a setting that decides who reaches DorkOS, its accounts and keys, or the code it runs still waits for "Confirm it's you".
