---
covers:
  - 'feat(cloud-api): add the sharing_off Publish refusal to the contract'
  - 'feat(cloud-api): sharing_off covers every call that widens or changes a shared page'
  - 'fix(cloud-api): the Publish MCP commit tool can return sharing_off'
  - 'fix(cloud-api): asking for a widening approval answers approval_unavailable, not sharing_off'
---

### Added

- The DorkOS Cloud contract now names one more answer for Publish: "Sharing pages is off." It is groundwork only. Nothing in the app sends it or shows it yet. When it arrives, it can stop new sharing (turning on a password or the link, making a new password, adding someone to a page's list) and changes to what a shared page shows, including an agent's update through DorkOS Publish's MCP server. Updating a page only you can open, unsharing a page and taking it down will always work.
