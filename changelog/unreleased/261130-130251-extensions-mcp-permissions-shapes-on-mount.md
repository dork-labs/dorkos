---
covers:
  - 'feat(api): the MCP server lists, the default permissions, the Shape list, the mini app rescans and a workspace’s ports move onto the capability mount'
---

### Changed

- Seven parts of DorkOS now answer through the same door as its other actions: the list of MCP servers every agent gets and who may use one without asking, what agents may do by default, the list of installed Shapes, looking again for mini apps, loading a folder's mini apps, and a workspace's dev ports. Their addresses, answers and who may use them are the same, and each answers a sign-in on your Wi-Fi as it did before.
- An agent whose access was turned off is now refused when it asks DorkOS to look again for mini apps, load a folder's mini apps or read a workspace's dev ports, with a clear message that its permissions block them. Before, these ran for it.
- Sending no body when asking for a workspace's dev ports now says which field is missing.
