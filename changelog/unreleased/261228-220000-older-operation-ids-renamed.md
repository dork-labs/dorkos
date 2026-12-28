---
covers:
  - 'docs(changelog): name the API operation ids that changed in 0.152.0 to 0.166.0'
---

### Note for people upgrading

- Eighteen more operation ids in DorkOS's API document got new names between 0.152.0 and 0.166.0. If you last generated a client before a release named below, regenerate it and update the method names you call. The paths stay the same.
- Operation ids renamed in 0.166.0:
  - `agents.getInstructions` is now `instructions.view_agent`
  - `connectors.getProgramReviews` is now `connectors.get_program_review`
  - `connectors.listAccessible` is now `connectors.list_accessible_connections`
  - `connectors.listAccessibleOperations` is now `connectors.list_accessible_operations`
  - `connectors.listAccessibleSubscriptions` is now `connectors.list_accessible_subscriptions`
  - `connectors.listCatalog` is now `connectors.list_catalog`
  - `connectors.listUsageAgent` is now `connectors.list_agent_usage`
  - `marketplace.createHeldBackDecision` is now `marketplace.decide_held_back`
  - `marketplace.createPackagesKeepFiles` is now `marketplace.keep_files`
  - `marketplace.createSources` is now `marketplace.add_source`
  - `marketplace.deleteSourcesByQuery` is now `marketplace.remove_source`
- Operation ids renamed in 0.164.0:
  - `connectors.deleteProvidersCredential` is now `connectors.remove_provider_key`
  - `marketplace.getPackages` is now `marketplace.read_package`
- Operation ids renamed in 0.162.0:
  - `mcpServers.update` is now `mcp.set_global_server_access`
- Operation ids renamed in 0.153.0:
  - `files.createCopies` is now `files.copy`
  - `mesh.getAgents` is now `mesh.get_agent`
  - `mesh.getAgentsHealth` is now `mesh.agent_health`
- Operation ids renamed in 0.152.0:
  - `workspaces.getLookup` is now `workspaces.lookup`
