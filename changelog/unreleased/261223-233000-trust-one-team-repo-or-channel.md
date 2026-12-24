---
covers:
  - 'feat(permissions): a trusted account narrowed to one team, repo or channel matches only reads proven there (fewer asks 4b)'
  - "refactor(startup): the trusted sources' boot wiring lives beside the other permission wiring"
  - 'feat(permissions): narrow a trusted Linear, GitHub or Slack account to one team, repo or channel (fewer asks 4b)'
  - 'refactor(connectors): the read-scope proof learns whether an account is narrowed through a port wired at boot'
  - 'fix(connectors): a repo read whose path could leave the repo, or that names a pull request ref, proves no place'
  - "fix(permissions): an MCP endpoint's command is looked up the way its runtime starts it (fewer asks 4b)"
  - "fix(permissions): the MCP add card shows an address's query parameters by name only (fewer asks 4b)"
  - 'fix(permissions): the MCP add card shows a secret-named argument without its value (fewer asks 4b)'
  - 'fix(permissions): a Claude Code launch whose folder settings set any variable records no stdio endpoint'
---

### Added

- When you trust a Linear, GitHub or Slack account in Settings → Permissions → Trusted sources, you can now trust just one part of it: one Linear team, one GitHub repo or one Slack channel. Your agents then stop asking first only after reading from that part, and still ask after reading anywhere else in the account. Each choice says who else can write there: guests and connected apps in a Linear team, outside helpers in a GitHub repo, and people from other companies in a Slack channel. In a GitHub repo, only the code, its history and its branches count. Issues, pull requests and comments still make your agents ask first, because people outside your team can write them.
