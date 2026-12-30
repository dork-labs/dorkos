---
covers:
  - 'fix(cli): dorkos telemetry status says when an npm build shares by default'
---

### Fixed

- `dorkos telemetry status` now says when an npm or Homebrew install is sharing. If you installed DorkOS with npm or Homebrew and never made a choice, it could say sharing was off when it was on. This started in 0.154.0. Until you make a choice, it also says the DorkOS app can differ from what it shows.
