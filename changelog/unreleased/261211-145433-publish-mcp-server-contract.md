---
covers:
  - "feat(cloud-api): the wire shapes of Publish's remote MCP server (DOR-5571)"
  - 'fix(cloud-api): every Publish MCP tool input refuses an argument it does not take (DOR-5571)'
---

### Added

- The cloud contract now describes DorkOS Publish as a remote MCP server, so any agent that speaks MCP can publish, update, narrow and take down your pages with an account key. Files go to single-use upload addresses, never through a tool call, and letting more people open a page still needs your yes (DOR-5571)
