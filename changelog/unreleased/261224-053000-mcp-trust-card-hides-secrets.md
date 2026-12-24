---
covers:
  - "fix(permissions): an MCP endpoint's command is looked up the way its runtime starts it (fewer asks 4b)"
  - "fix(permissions): the MCP add card shows an address's query parameters by name only (fewer asks 4b)"
  - 'fix(permissions): the MCP add card shows a secret-named argument without its value (fewer asks 4b)'
  - 'fix(permissions): a Claude Code launch whose folder settings set any variable records no stdio endpoint'
---

### Fixed

- When you trust an MCP server in Settings → Permissions → Trusted sources, the card no longer shows the values of keys, tokens or passwords in its address or settings. It shows their names only. A server whose start depends on a folder's own settings or on a variable is now never trusted, so your agents still ask first after using it.
