---
covers:
  - 'feat(permissions): trust an MCP server only at the endpoint it was added with (fewer asks 4c)'
  - 'feat(permissions): a person reads the MCP servers that can be trusted (fewer asks 4c)'
  - 'feat(permissions): pick an MCP server to trust, and see the exact endpoint it binds to (fewer asks 4c)'
  - 'refactor(permissions): one module captures and fingerprints MCP endpoints'
  - 'feat(permissions): a trusted account narrowed to one team, repo or channel matches only reads proven there (fewer asks 4b)'
  - "refactor(startup): the trusted sources' boot wiring lives beside the other permission wiring"
---

### Added

- You can now trust an MCP server in Settings → Permissions → Trusted sources. Pick it from a list, and the page shows exactly what you're trusting: its web address, or the command it runs with its arguments, folder and the names of its settings (never their secret values). The trust holds only while the server runs exactly that way. If its address or command changes, or another server takes its name, your agents ask first again. When a server downloads its code each time it starts, the page warns that the code can change without anything shown changing.
