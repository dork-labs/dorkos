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
  - 'feat(client): a security fix on offer is a Needs-you card in the Inbox, with Update… and a skip asked twice (DOR-3069)'
  - 'feat(client): the Installed row says a security fix is one, keeps a skipped one with Update anyway, and opens an update the Inbox links to (DOR-3069)'
  - 'feat(client): Marketplace in the sidebar counts the packages with an update (DOR-3829)'
  - 'feat(client): Update notices in Settings → Notifications: all updates, security fixes only, or off (DOR-3069)'
  - 'fix(marketplace): the Activity row for several updates keeps its list in the body, so "and N more" is never cut; the card shows versions before the summary (DOR-3829)'
  - 'refactor(client): the security-fix card and the Installed link take what they need as arguments, with no new own-module mocks; transport and mock slices leave over-limit files alone (DOR-3069)'
  - "fix(client): review round 1 and the designer's notes on the security-fix card (DOR-3069, DOR-3829)"
  - 'fix(client): review round 2 on the security-fix card (DOR-3069)'
  - 'fix(client): find the Inbox panel when the skip confirm opens, while the list is surely on screen (DOR-3069)'
  - 'fix(marketplace): CI on the update notices (DOR-3069)'
  - 'fix(client): the update notices read every page, skip calls marketplace.skip_security_update, and focus finds the Inbox panel by its own slot (DOR-3069)'
  - 'fix(marketplace): the update notices read as the designer approved on #5310: display names, v-versions, the arrow body, and a list in the body (DOR-3069, DOR-3829)'
  - 'fix(marketplace): a failed update check keeps the security card it found before (DOR-3069)'
  - 'refactor(server): keep dorkos-tool-reads and index.ts under the line limit after the merge (DOR-3069)'
  - 'feat(marketplace): security fixes and new versions reach the person in the Inbox, Activity and on Marketplace (DOR-3069, DOR-3829)'
  - 'fix(marketplace): an update link always opens the confirm, never applies by itself (DOR-3069)'
  - "fix(marketplace): the designer's three copy edits on the security-fix notices (DOR-3069)"
---

### Added

- Marketplace authors can mark a release as a security fix in `dorkos.json`, and the update check says when an update includes one, even a release it skips past (DOR-3069).
- DorkOS checks your installed packages for updates in the background, every few hours. A security fix sends you a notification; other new versions add one row to Activity (DOR-3069, DOR-3829).
- A security fix on offer is a card in your Inbox, with Update… and Skip this version. Marketplace counts the packages with an update, and Settings → Notifications → Update notices chooses what you hear about (DOR-3069, DOR-3829).
