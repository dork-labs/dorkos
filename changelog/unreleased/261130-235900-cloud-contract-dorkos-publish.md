---
covers:
  - 'feat(cloud-api): the DorkOS Publish contract and its test service (DOR-5568)'
---

### Added

- The public cloud contract now describes DorkOS Publish: publishing a folder of web files as a page with a link of its own, updating it, choosing who can open it (a list of addresses and domains, a password, or anyone with the link), pinning a version, taking a page down, and seeing who opened it. A key can do only what it was made for, and a program that may publish but not share asks a person to approve before anyone new can open a page. Nothing in the app uses it yet (DOR-5568).
