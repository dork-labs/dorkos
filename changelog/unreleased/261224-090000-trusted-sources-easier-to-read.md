---
covers:
  - 'feat(permissions): a trusted MCP entry keeps a short endpoint line, and a trusted-source change answers its history id (fewer asks 4b)'
  - "feat(permissions): the designer's pass on Settings → Permissions → Trusted sources (fewer asks 4b)"
  - "fix(permissions): size the unpinned warning's icon with a token"
---

### Changed

- Settings → Permissions → Trusted sources is easier to read. Two entries for the same MCP server now show the address or command each was added with, so you can tell them apart. An account you trust for one team, repo or channel says who else can write there.
- Stopping trust in a source now shows Undo. After you trust one, the card says it is waiting for your OK until the list shows it.
- When you trust an account for one GitHub repo or Slack channel, you can paste its link instead of typing the name or ID.
