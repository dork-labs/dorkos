---
covers:
  - 'feat(cloud-api): remove the cloud home content host, page reports and take-down (DOR-5569)'
  - "feat(cloud-api): remove the cloud home's content host, page reports and take-down (DOR-5569)"
---

### Removed

- `@dork-labs/cloud-api` no longer lets your DorkOS in the cloud serve published pages. The content host in its assignment, the call that sent a page report and the command that took a page down are gone, and a page read is no longer something that wakes it. Published pages get a home of their own in a later change. Nothing in the app used these yet, so nothing you see changes. An older service that still sends them is read safely: the content host is ignored, and a wake it names for a page reads as a cause this release does not know (DOR-5569).
