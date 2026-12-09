---
covers:
  - 'feat(marketplace): a marketplace can mark a release as a security fix, and the update check says when an update reaches one (DOR-3069)'
  - "fix(marketplace): a security fix's summary is outsider text: capped at 200 characters, made plain, and reading it marks an agent's turn (DOR-3069)"
  - 'feat(marketplace): a background check tells the person when an installed package has a security fix or is behind (DOR-3069, DOR-3829)'
  - 'fix(marketplace): review round 1 on the update notices (DOR-3069)'
  - 'fix(marketplace): review round 2 on the update notices (DOR-3069)'
  - "feat(marketplace): the update notices follow the designer's spec (DOR-3069, DOR-3829)"
  - 'refactor(capabilities): one security-summary check for the three marketplace reads that carry one (DOR-3069)'
  - 'fix(marketplace): the Activity row names a package installed twice once, as the badge counts it (DOR-3829)'
  - 'fix(marketplace): CI on the update notices (DOR-3069)'
  - 'fix(marketplace): the update notices read as the designer approved on #5310: display names, v-versions, the arrow body, and a list in the body (DOR-3069, DOR-3829)'
  - 'fix(marketplace): a failed update check keeps the security card it found before (DOR-3069)'
  - 'refactor(server): keep dorkos-tool-reads and index.ts under the line limit after the merge (DOR-3069)'
---

### Added

- Marketplace authors can mark a release as a security fix in `dorkos.json`, and the update check says when an update includes one, even a release it skips past (DOR-3069).
- DorkOS checks your installed packages for updates in the background, every few hours. A security fix sends you a notification; other new versions add one row to Activity (DOR-3069, DOR-3829).
