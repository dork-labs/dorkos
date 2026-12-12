---
covers:
  - 'feat(api): a capability refusal can name the item it refuses (DOR-4978)'
---

### Changed

- Adding and removing an agent template now go through the same door as DorkOS's other actions. The addresses, the answers and who may use them are the same. A template id longer than 64 characters is shortened, ending in "…", when an error message repeats it.
