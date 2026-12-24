---
covers:
  - 'feat(api): step-up holds can see the request, and the three permission writes move onto the mount (DOR-4978)'
---

### Changed

- Choosing a preset, changing what agents may do by default, and undoing a permission change now go through the same door as DorkOS's other actions. Lowering is still immediate, and a raise or an Undo still waits for "Confirm it's you". From another device on your network, an Undo now says "Do this at this computer."
