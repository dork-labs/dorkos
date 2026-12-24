---
covers:
  - 'feat(api): a held capability can try its write first and hold mid-write; step-up sheets carry notes and sealed state (DOR-4978)'
  - "feat(api): an MCP server's switches and applying a reviewed grant change move onto the mount; routes/mcp-servers.ts goes (DOR-4978)"
  - "fix(api): the app turns an MCP server on or off through the mount's own name, and the API document shows both moved routes (DOR-4978)"
  - 'fix(api): the moved MCP switch and grant change keep every ratchet at or under main (DOR-4978)'
  - "refactor(startup): the test runtime's connector probes move out of capabilities.ts (DOR-4978)"
---

### Changed

- Turning an MCP server every agent gets on or off, and applying a reviewed change to what agents may do in a connected app, now go through the same door as DorkOS's other actions. Taking access away is still immediate, and giving more still waits for "Confirm it's you".
