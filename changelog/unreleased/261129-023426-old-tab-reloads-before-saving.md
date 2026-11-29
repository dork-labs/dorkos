---
covers:
  - 'fix(client): a tab left open during an update reloads before it saves anything'
  - 'fix(client): keep the old-tab reload bar clickable over an open dialog'
  - 'fix(client): old tabs hold uploads too, every answer names the version, and Reload is reachable in a dialog'
  - 'fix(client): the reload message skips popovers and is announced once'
  - 'fix(client): size the reload message icon with the icon token'
---

### Fixed

- A browser tab left open while DorkOS updates no longer saves anything with its old code. It asks you to reload first, so a button can't report something that didn't happen, like "Too late to cancel".
