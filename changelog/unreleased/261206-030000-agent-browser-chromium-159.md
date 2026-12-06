---
covers:
  - 'fix(browser): move the fallback Chromium to 159 with stable Playwright 1.65.2 (DOR-5659)'
  - "fix(browser): update the inspection fixture's library size for 1.65.2 (DOR-5659)"
---

### Changed

- When Google Chrome isn't installed, the Agent browser now downloads Chromium 159. It runs on Playwright 1.65.2, a stable release, in place of the earlier test build.
