---
covers:
  - 'feat(api): the file copy and the MCP config move onto the capability mount (DOR-4978)'
  - 'fix(api): tests follow the mcp-config and file-copy move (DOR-4978)'
---

### Changed

- Reading which MCP servers an agent folder has, and copying a file or folder in the file browser, now go through the same door as DorkOS's other reads and file changes. Nothing changes for you: the addresses, the answers and who may use them are the same.
- In the API document, two operations have new names: `mcpConfig.get` is now `mcp.config`, and `files.createCopies` is now `files.copy`. A generated client needs regenerating.
